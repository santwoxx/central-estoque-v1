#!/usr/bin/env python3
# ─────────────────────────────────────────────────────────────────
# Relatório de estoque do ERP (PDF) → JSON de carga do sistema
#
#   python tools/estoque-time-sistemas.py <relatorio.pdf> <PREFIXO> <saida.json> [--loja=Nome] [--varejo-nos-dois | --menor-a-vista] [--substituir-custo]
#
# Exemplo (Valença, 22/09/2026):
#   python tools/estoque-time-sistemas.py "estoque valencia.pdf" VALENCA frontend/src/valenca_estoque.json --loja=Valença
#
# Exemplo (SAJ, 14/10/2026):
#   python tools/estoque-time-sistemas.py "estoque atualizado saj.pdf" SAJ frontend/src/saj_estoque.json "--loja=Saj pneus"
#
# DOIS RELATÓRIOS são aceitos, reconhecidos sozinhos pelo cabeçalho:
#
#   1. Time Sistemas — "RELATÓRIO DE ESTOQUE", com P. Varejo e P. Atacado.
#      Usado em Valença, SAJ e Central Autocenter.
#
#   2. "LISTAGEM DE PRODUTOS" — o relatório da Central Autocar. Tem um preço
#      só, e a coluna do preço cabe em 6 caracteres: de mil reais para cima o
#      ERP corta o último centavo na impressão ("1079,00" sai "1079,0") e a
#      quantidade vem grudada logo depois. A conferência contra o rodapé é o
#      que garante que a separação preço/quantidade ficou certa — em 74
#      produtos, um erro de um dígito muda o total e o script se recusa a
#      gravar.
#
# O JSON gerado é o que o botão "Sincronizar Estoque <loja>" (Cadastros e
# Ajustes, só administrador) carrega. Formato:
#
#   { "report": { sistema, data/hora, filtros, totais conferidos... },
#     "items":  [ { sku, brand, model, size, quantity, preços... }, ... ] }
#
# O bloco "report" é o que permite ao sistema SINCRONIZAR em vez de só
# cadastrar: com a data/hora do relatório ele soma ao saldo do ERP o que foi
# movimentado no sistema DEPOIS da emissão (senão uma venda feita às 10h seria
# desfeita por um relatório das 8h), e com os filtros ele sabe se o relatório
# cobre a loja inteira — só então um produto que sumiu da lista pode ser zerado.
# Arquivos antigos (uma lista pura, sem "report") continuam aceitos: para eles
# o botão só cadastra o que falta, como antes.
#
# O que ele faz, e por quê:
#   • Lê o PDF pelas POSIÇÕES das colunas (modo "layout" do pypdf), não por
#     espaço: há descrições com espaço duplo no meio, e o campo Referência às
#     vezes vem preenchido com lixo (ex.: um preço digitado ali).
#   • CONFERE contra o rodapé do próprio relatório (quantidade de produtos,
#     saldo e os dois totais em R$). Se não bater centavo por centavo, para sem
#     gravar nada — um JSON incompleto viraria estoque errado.
#   • Separa medida / marca / modelo por dicionário de marcas, e não pela
#     "primeira palavra depois da medida" (que gerava marcas como "R" e "XL").
#   • Preços: à vista = P. Atacado, a prazo = P. Varejo. No ERP o Varejo é
#     sempre Atacado + 4%, a mesma regra das outras lojas no sistema.
#     `--varejo-nos-dois` usa o Varejo nos dois campos.
#   • Câmaras de ar, protetores e rodas entram com a categoria no campo marca
#     ("CAMARA DE AR", "PROTETOR", "RODA"), para ficarem separadas dos pneus
#     nos filtros. A descrição original do ERP fica sempre em `description`.
#
# Requer: pip install pypdf
# ─────────────────────────────────────────────────────────────────
import re, json, io, sys, os
from collections import Counter
from datetime import datetime, timezone, timedelta
from pypdf import PdfReader

# O console do Windows abre em cp1252 e derrubava o relatório de alertas na
# primeira seta "→" — depois de já ter gravado o JSON, o que dava a impressão
# de que a carga tinha falhado.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

if len(sys.argv) < 4:
    print("uso: estoque-time-sistemas.py <relatorio.pdf> <PREFIXO> <saida.json> [--loja=Nome] [--varejo-nos-dois]")
    sys.exit(2)

PDF, PREFIX, OUT = sys.argv[1], sys.argv[2].upper(), sys.argv[3]
# --menor-a-vista: o MENOR dos dois preços vai para o à vista e o maior para o
# a prazo. É o caso da Itabuna Pneus, cujo Time traz o Atacado ACIMA do Varejo
# (o contrário das outras lojas): a regra padrão deixaria o a prazo menor que o
# à vista, o que o sistema recusa.
PRICE_MODE = ("varejo_ambos" if "--varejo-nos-dois" in sys.argv
              else "menor_vista" if "--menor-a-vista" in sys.argv
              else "atacado_vista")
STORE = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--loja=")), PREFIX.title())

DESC_COL = 45   # descrição começa na coluna 51; antes dela (após o código) ficam referência e código de barras
REF_MAX = 28    # referência fica por volta da coluna 17; código de barras entre 31 e 39

num = lambda s: float(s.replace(".", "").replace(",", "."))

seg = re.compile(r"\S+(?: \S+)*")

READER = PdfReader(PDF)
PAGES = [p.extract_text(extraction_mode="layout") for p in READER.pages]

# Fuso do relatório: o PDF grava a hora de criação com o fuso ("-03'00'"). Sem
# ele, assume o horário de Brasília — o ERP roda nas lojas, todas em UTC-3.
try:
    PDF_TZ = READER.metadata.creation_date.tzinfo if READER.metadata and READER.metadata.creation_date else None
except Exception:
    PDF_TZ = None
PDF_TZ = PDF_TZ or timezone(timedelta(hours=-3))

# Preenchidos pela leitura do relatório: os segundos da hora de emissão (o
# texto das observações usa só hh:mm) e os filtros do cabeçalho.
REPORT_TIME = {"segundos": "00"}
FILTROS = {}


def segments(line):
    return [(m.start(), m.group()) for m in seg.finditer(line)]


def ler_time_sistemas():
    """RELATÓRIO DE ESTOQUE do Time Sistemas: P. Varejo e P. Atacado separados."""
    rows, footer, report_date = [], None, ""
    for pi, page in enumerate(PAGES, 1):
        for line in page.splitlines():
            parts = segments(line)
            if not parts:
                continue
            text = line.strip()
            dm = re.search(r"(\d{2}/\d{2}/\d{4} \d{2}:\d{2})(:\d{2})?", text)
            if dm and "Time Sistemas" in text:
                report_date = dm.group(1)
                REPORT_TIME["segundos"] = (dm.group(2) or ":00")[1:]
            # Cabeçalho: "Grupo: Todos   Saldo: Positivos" / "Marca: Todas ...".
            # São os filtros com que o relatório foi tirado — ver `completo`.
            if pi == 1:
                for k, v in re.findall(r"\b(Grupo|Marca|Saldo):\s*(\S+)", text):
                    FILTROS.setdefault(k, v)
            if "Quantidade de produtos na lista" in text:
                nums = re.findall(r"[\d.]+,\d+|\d+", text.split(":", 1)[1])
                footer = {"produtos": int(nums[0]), "saldo": num(nums[1]), "varejo": num(nums[2]), "atacado": num(nums[3])}
                continue
            # Linha de produto: começa com o código e tem "UN" seguido de 3 números.
            if not re.fullmatch(r"\d+", parts[0][1]):
                continue
            un_idx = next((i for i, (_, t) in enumerate(parts) if t == "UN"), None)
            if un_idx is None or len(parts) < un_idx + 4:
                continue
            codigo = parts[0][1]
            ref, barcode = "", ""
            desc_parts = []
            for col, t in parts[1:un_idx]:
                if col >= DESC_COL:
                    desc_parts.append(t)
                elif col < REF_MAX:
                    ref = t
                else:
                    barcode = t
            saldo, varejo, atacado = (num(parts[un_idx + k][1]) for k in (1, 2, 3))
            rows.append({
                "page": pi, "codigo": codigo, "referencia": ref, "barcode": barcode,
                "descricao": " ".join(desc_parts), "saldo": saldo, "varejo": varejo, "atacado": atacado
            })

    tot = {
        "produtos": len(rows),
        "saldo": round(sum(r["saldo"] for r in rows), 3),
        "varejo": round(sum(r["saldo"] * r["varejo"] for r in rows), 2),
        "atacado": round(sum(r["saldo"] * r["atacado"] for r in rows), 2),
    }
    ok = bool(footer) and all(abs(footer[k] - tot[k]) < 0.005 for k in footer)
    resumo = (f"{tot['produtos']} produtos, {int(tot['saldo'])} un, "
              f"varejo R$ {tot['varejo']:,.2f}, atacado R$ {tot['atacado']:,.2f}")
    return rows, report_date, ok, footer, tot, resumo, "Time Sistemas"


# Preço e quantidade saem GRUDADOS numa coluna só ("330,005" = R$ 330,00 e 5
# un). O que separa os dois é a quantidade de casas: até 999,99 o ERP imprime
# os dois centavos; de 1.000,00 para cima a coluna tem 6 caracteres e ele corta
# o último ("1079,00" vira "1079,0"). O total do rodapé é a prova de que a
# separação ficou certa.
PRECO_QTD = [
    re.compile(r"^(\d{1,3},\d{2})(\d+)$"),   # 330,005 → 330,00 + 5
    re.compile(r"^(\d{4,},\d)(\d+)$"),       # 1079,04 → 1079,0 + 4
]
LISTAGEM_DESC_COL = 36

# Linhas de cabeçalho/rodapé de página, que não são continuação de descrição.
CABECALHO = ("LISTAGEM DE PRODUTOS", "SITUA", "CÓDIGO", "C�DIGO", "GRUPO", "emitido em", "Pág.")


def ler_listagem_produtos():
    """LISTAGEM DE PRODUTOS: um preço só, e a descrição quebra em várias linhas."""
    linhas = [(line, segments(line)) for page in PAGES for line in page.splitlines()]
    linhas = [(l, p) for l, p in linhas if p]

    # O GRUPO fica entre a descrição e a coluna UND. Quando a descrição é larga,
    # os dois saem grudados num segmento só ("...ULTRACONTACT PNEUS (ITABUNA
    # PNEUS)"). Então primeiro recolhemos os nomes de grupo que aparecem
    # sozinhos e depois usamos essa lista para separar os grudados — em vez de
    # chutar por posição de coluna, que muda de linha para linha neste relatório.
    candidatos = set()
    for line, parts in linhas:
        un = next((i for i, (_, t) in enumerate(parts) if t == "UN"), None)
        if un and re.match(r"^\d+\s", parts[0][1]):
            candidatos.add(parts[un - 1][1])
    grupos = []
    for g in sorted(candidatos, key=len):
        if not any(g.endswith(" " + real) for real in grupos):
            grupos.append(g)

    rows, footer, report_date, problemas = [], None, "", []
    for line, parts in linhas:
        m = re.search(r"CUSTO COMPRA>+\s*([\d.,]+).*QTD\. TOTAL>+\s*(\d+).*VALOR TOTAL>+\s*([\d.,]+)", line)
        if m:
            footer = {"custo": num(m[1]), "qtd": int(m[2]), "valor": num(m[3])}
            continue
        d = re.search(r"emitido em (\d{2}/\d{2}/\d{4})-?\s*(\d{2}:\d{2})", line)
        if d:
            report_date = f"{d[1]} {d[2]}"
        un = next((i for i, (_, t) in enumerate(parts) if t == "UN"), None)
        cabeca = re.match(r"^(\d+)\s+(.*)$", parts[0][1]) if parts[0][0] < 20 else None

        if un is not None and cabeca and un + 1 < len(parts):
            bruto = parts[un + 1][1]
            pq = next((rx.match(bruto) for rx in PRECO_QTD if rx.match(bruto)), None)
            if not pq:
                problemas.append(f"preço/quantidade ilegível: {bruto!r}")
                continue
            ref = next((t for c, t in parts[1:un] if 20 <= c < LISTAGEM_DESC_COL), "")
            desc = [t for c, t in parts[1:un] if c >= LISTAGEM_DESC_COL]
            if desc:
                for g in grupos:
                    if desc[-1] == g:
                        desc.pop()
                        break
                    if desc[-1].endswith(" " + g):
                        desc[-1] = desc[-1][:-len(g) - 1]
                        break
            preco = num(pq[1])
            rows.append({
                "page": 0, "codigo": cabeca[1], "referencia": ref if ref != cabeca[1] else "",
                "barcode": "" if cabeca[2].startswith("SEM GTIN") else cabeca[2],
                "descricao": " ".join(desc), "saldo": float(pq[2]),
                "varejo": preco, "atacado": preco
            })
        elif (rows and un is None and parts[0][0] <= 55
              and all(LISTAGEM_DESC_COL <= c <= 70 for c, _ in parts)
              and not any(k in line for k in CABECALHO)):
            # Continuação da descrição da linha de cima ("CONTACT", "ONE").
            # O teste de coluna sozinho não bastava: o cabeçalho da página
            # seguinte ("LISTAGEM DE PRODUTOS", na coluna 67) caía aqui e era
            # colado no fim da descrição do último pneu da página anterior.
            rows[-1]["descricao"] += " " + " ".join(t for _, t in parts)

    tot = {
        "produtos": len(rows),
        "qtd": int(sum(r["saldo"] for r in rows)),
        "valor": round(sum(r["saldo"] * r["varejo"] for r in rows), 2),
    }
    ok = (not problemas) and bool(footer) and footer["qtd"] == tot["qtd"] and abs(footer["valor"] - tot["valor"]) < 0.005
    for p in problemas:
        print("  !", p)
    resumo = f"{tot['produtos']} produtos, {tot['qtd']} un, total R$ {tot['valor']:,.2f}"
    return rows, report_date, ok, footer, tot, resumo, "Listagem de Produtos"


def ler_time_modelo3():
    """RELATÓRIO DE ESTOQUE do Time, "Modelo 3 - Custo, Preço e Margem do período"
    (tabela de pneus da Itabuna Pneus, 14/12/2026): Código, Descrição, Un,
    Saldo, Preço, Custo e Margem — um preço só e sem Referência/Cód. de barras.
    O rodapé traz a quantidade de produtos, o total em preço (saldo × preço) e
    o total em custo (saldo × custo); os três têm que bater."""
    rows, footer, report_date = [], None, ""
    for pi, page in enumerate(PAGES, 1):
        for line in page.splitlines():
            parts = segments(line)
            if not parts:
                continue
            text = line.strip()
            dm = re.search(r"(\d{2}/\d{2}/\d{4} \d{2}:\d{2})(:\d{2})?", text)
            if dm and "Time Sistemas" in text:
                report_date = dm.group(1)
                REPORT_TIME["segundos"] = (dm.group(2) or ":00")[1:]
            if pi == 1:
                for k, v in re.findall(r"\b(Grupo|Marca|Saldo):\s*(\S+)", text):
                    FILTROS.setdefault(k, v)
            if "Quantidade de produtos na lista" in text:
                nums = re.findall(r"[\d.]+,\d+|\d+", text.split(":", 1)[1])
                footer = {"produtos": int(nums[0]), "preco": num(nums[1]), "custo": num(nums[2])}
                continue
            if not re.fullmatch(r"\d+", parts[0][1]):
                continue
            un_idx = next((i for i, (_, t) in enumerate(parts) if t == "UN"), None)
            if un_idx is None or len(parts) < un_idx + 4:
                continue
            saldo, preco, custo = (num(parts[un_idx + k][1]) for k in (1, 2, 3))
            rows.append({
                "page": pi, "codigo": parts[0][1], "referencia": "", "barcode": "",
                "descricao": " ".join(t for _, t in parts[1:un_idx]),
                "saldo": saldo, "varejo": preco, "atacado": preco, "custo": custo
            })
    tot = {
        "produtos": len(rows),
        "preco": round(sum(r["saldo"] * r["varejo"] for r in rows), 2),
        "custo": round(sum(r["saldo"] * r["custo"] for r in rows), 2),
    }
    ok = bool(footer) and all(abs(footer[k] - tot[k]) < 0.005 for k in footer)
    resumo = (f"{tot['produtos']} produtos, {int(sum(r['saldo'] for r in rows))} un, "
              f"preço R$ {tot['preco']:,.2f}, custo R$ {tot['custo']:,.2f}")
    return rows, report_date, ok, footer, tot, resumo, "Time Sistemas (Modelo 3)"


EH_LISTAGEM = any("LISTAGEM DE PRODUTOS" in p for p in PAGES)
EH_MODELO3 = not EH_LISTAGEM and any("Custo, Pre" in p and "Margem" in p for p in PAGES)
rows, report_date, conferiu, footer, tot, resumo, REPORT_NAME = (
    ler_listagem_produtos() if EH_LISTAGEM else ler_time_modelo3() if EH_MODELO3 else ler_time_sistemas()
)

if not conferiu:
    print("NÃO CONFERE com o rodapé do relatório — nada foi gravado.")
    print("  rodapé  :", footer)
    print("  extraído:", tot)
    sys.exit(1)
dups = sorted({r["codigo"] for r in rows if [x["codigo"] for x in rows].count(r["codigo"]) > 1})
if dups:
    print("Códigos repetidos no relatório:", dups, "— nada foi gravado.")
    sys.exit(1)
print(f"Conferido com o rodapé ({REPORT_NAME}): {resumo}")

old = []
if os.path.exists(OUT):
    try:
        old = json.load(io.open(OUT, encoding="utf-8"))
        # Formato novo ({"report", "items"}) ou o antigo (a lista pura).
        old = old.get("items", []) if isinstance(old, dict) else old
    except Exception:
        old = []

# ── Marcas: nome oficial ← como o ERP escreve (inclusive truncado pela coluna
# e com erro de digitação). A busca é por PALAVRA inteira.
BRANDS = [
    ("MAXTREK", ["MAXTREK", "MAXTRE"]),
    ("TERRENA", ["TERRENA"]),
    # "SPM" é como a SAJ escreve Speedmax: o mesmo pneu "MH01" aparece como
    # "MH01 SPEEDMAX" na Valença e "MH01 SPM" na SAJ.
    ("SPEEDMAX", ["SPEEDMAX", "SPM"]),
    ("ATLANDER", ["ATLANDER"]),
    ("DYNAMO", ["DYNAMO"]),
    # "CF1000 A/T COMFO": a coluna corta a marca em qualquer letra.
    ("COMFORSER", ["COMFORSER", "COMFORSE", "COMFORS", "COMFOR", "COMFO"]),
    ("CONTINENTAL", ["CONTINENTAL", "CONT", "CONTI", "CONTINELTNAL"]),
    ("GENERAL TIRE", ["GENERAL", "GENERALTIRE"]),
    ("LANDSPIDER", ["LANDSPIDER"]),
    ("COMPASAL", ["COMPASAL", "COMPAS"]),
    ("BLACKARROW", ["BLACKARROW"]),
    # "235/55 ZR18 104W XL PROZAX SPORT DOVR" (SAJ, 24/11/2026): cortada no fim.
    ("DOVROAD", ["DOVROAD", "DOVROA", "DOVRO", "DOVR"]),
    ("ONYX", ["ONYX"]),
    ("APTANY", ["APTANY"]),
    ("WANLI", ["WANLI"]),
    ("ZMAX", ["ZMAX"]),
    ("AUTOGREEN", ["AUTOGREEN", "AUTOGREE"]),
    ("HAIDA", ["HAIDA"]),
    ("XBRI", ["XBRI", "XBR", "XB"]),
    ("LINGLONG", ["LINGLONG"]),
    ("WESTLAKE", ["WESTLAKE", "WESLAKE"]),
    ("FARROAD", ["FARROAD"]),
    ("SUNSET", ["SUNSET"]),
    ("TRAZANO", ["TRAZANO"]),
    ("GRIPMASTER", ["GRIPMASTER", "GRIPMASTE"]),
    ("LONGMARCH", ["LONGMARCH"]),
    ("ARISUN", ["ARISUN"]),
    ("BONNA", ["BONNA"]),
    ("FLEXEN", ["FLEXEN"]),
    # A Itabuna escreve "MICHELLIN" (10/12/2026): sem o alias, a mesma marca
    # entrava grafada de dois jeitos e o sistema não casava com a SAJ/Valença.
    ("MICHELIN", ["MICHELIN", "MICHELLIN"]),
    ("PIRELLI", ["PIRELLI"]),
    ("CENTELLA", ["CENTELLA"]),
    # Marcas da tabela de pneus da Itabuna (14/12/2026) que não estavam aqui:
    # sem elas a marca saía pela "primeira palavra que sobra", com alerta.
    ("DERUIBO", ["DERUIBO"]),
    ("DOUBLESTAR", ["DOUBLESTAR"]),
    ("NEUPAR", ["NEUPAR"]),
    ("SUPERCARGO", ["SUPERCARGO"]),
    ("AGATE", ["AGATE"]),
    ("DPLUS", ["DPLUS"]),
    ("FRICO", ["FRICO"]),
    ("FORCEMAX", ["FORCEMAX"]),
    ("EVEREST", ["EVEREST"]),
    ("ASCENSO", ["ASCENSO"]),
    ("MRL", ["MRL"]),
    ("FORERUNNER", ["FORERUNNER"]),
    ("FIRESTONE", ["FIRESTONE"]),
    ("APLUS", ["APLUS"]),
    ("BRIDGESTONE", ["BRIDGESTONE"]),
    ("GOODYEAR", ["GOODYEAR"]),
    ("DUNLOP", ["DUNLOP"]),
    ("JK TYRE", ["JK", "JKTYRE"]),
    ("APOLLO", ["APOLLO"]),
    ("CHENGSHAN", ["CHENGSHAN", "CHENGSAN"]),
    ("HIFLY", ["HIFLY"]),
    ("MAXZEZ", ["MAXZEZ"]),
    ("ITARO", ["ITARO"]),
    ("LUISTONE", ["LUISTONE"]),
    ("AUSTONE", ["AUSTONE"]),
    ("EVOXX", ["EVOXX"]),
    ("SUNWIDE", ["SUNWIDE"]),
    ("LANVIGATOR", ["LANVIGATOR"]),
    ("DURABLE", ["DURABLE"]),
    ("ASCENSO", ["ASCENSO"]),
    ("MRL", ["MRL"]),
    ("FARMAX", ["FARMAX"]),
    ("KAPSEN", ["KAPSEN"]),
]
ALIAS = {a: canon for canon, aliases in BRANDS for a in aliases}

# Marcas de duas palavras, na ordem em que aparecem.
TWO_WORD = [("LING", "LONG", "LINGLONG"), ("SPEED", "MAX", "SPEEDMAX"), ("ROYAL", "BLACK", "ROYAL BLACK"),
            ("DRIVE", "FORCE", "DRIVE FORCE"), ("GOLDEN", "CROWN", "GOLDEN CROWN")]

# Palavras grudadas pelo ERP: "CONTICROSSCONTACT" = Continental CrossContact.
GLUED_CONTI = re.compile(r"^CONTI?(CROSS|PREMIUM|ECO|SPORT|VAN|ULTRA|POWER)", re.I)

# Linha de pneu que decide a marca MESMO que outra palavra de marca apareça:
# Altimax e Grabber são General Tire, ainda que a loja escreva "CONT" ao lado.
PRIORITY_IMPLIES = [
    (r"\bALTIMAX\b|\bGRABBER\b", "GENERAL TIRE", {"CONT", "GENERAL", "GEN", "CO", "GENERALTIRE"}),
    # Bravuris é da Barum, que é da Continental. Valença e SAJ escrevem "CONT"
    # ou nada e já estão cadastradas como CONTINENTAL; a Central Autocar escreve
    # "BARUM". Sem esta linha, o MESMO pneu entraria como duas marcas e duas
    # descrições diferentes, e o sistema deixaria de enxergar que a outra loja
    # tem o pneu que falta aqui. A palavra BARUM continua na descrição do ERP.
    (r"\bBRAVURIS\b", "CONTINENTAL", {"CONT", "BARUM"}),
]

# Linha de produto que o ERP não marca, mas é inconfundível — e a própria loja
# escreve a marca em outras linhas do mesmo pneu (ex.: "POWC 2 CONT").
MODEL_IMPLIES = [
    (r"\bPOWER ?CONTACT\b", "CONTINENTAL"),
    (r"\bULTRA ?CONTACT\b", "CONTINENTAL"),
    (r"\bPREMIUM ?CONTACT", "CONTINENTAL"),
    (r"\bCROSS ?CONTACT\b", "CONTINENTAL"),
    (r"\bVAN ?CONTACT\b", "CONTINENTAL"),
    (r"\bVANCAP\b", "CONTINENTAL"),
    (r"\bBRAVURIS\b", "CONTINENTAL"),
    (r"\bDUELLER\b", "BRIDGESTONE"),
    (r"\bECOPLUS\b", "XBRI"),
    # Itabuna escreve "DIR ECOWAY P2" sem o XBRI; a SAJ escreve o mesmo pneu
    # como "XBRI ECOWAY P2" — sem esta linha as duas lojas divergem na marca.
    (r"\bECOWAY\b", "XBRI"),
    (r"\bX?FORZA\b", "XBRI"),
    (r"\bFRD\d+\b", "FARROAD"),
    (r"\bPEAKGRIP\b", "MAXZEZ"),
    (r"\bCF ?(?:1000|1100|3000)\b", "COMFORSER"),
    # A SAJ escreve "295/80 R22.5 DIR XBRI CURVE PLUS F1" num produto e só
    # "275/80R22.5 CURVE PLUS F1" no outro — sem esta linha, "CURVE" virava marca.
    (r"\bCURVE ?PLUS\b", "XBRI"),
    (r"\bDESTINATION\b", "FIRESTONE"),
    # Linhas que a loja às vezes escreve sem a marca: Maximus é da Maxtrek
    # ("MAXIMUS M2 MAXTRE") e Robusto é da XBRI ("XBRI ROBUSTO D2").
    (r"\bMAXIMUS\b", "MAXTREK"),
    (r"\bROBUSTO\b", "XBRI"),
]

# Marca dada por regra, mas sem certeza — sai com aviso para conferir.
UNSURE = {"DRIVE FORCE"}

# Correções de digitação evidentes (o texto original fica em `description`).
TYPOS = {"ZUPHIRA": "ZYPHIRA", "QUADRICULO": "QUADRICICLO", "OADTRACK": "ROADTRACK",
         "EMPINHADEIRA": "EMPILHADEIRA",
         # Itabuna, tabela de pneus de 14/12/2026: a mesma marca escrita de dois
         # jeitos virava duas marcas no filtro.
         "WESLTAKE": "WESTLAKE", "DERUBIO": "DERUIBO", "DOUBLESSTAR": "DOUBLESTAR",
         "BRACK": "BLACK", "FORERRUNER": "FORERUNNER"}

# Tokens técnicos que ficam só na descrição: índice de carga/velocidade
# ("81T", "112A8", "143/141", "106/104R"), lonas ("8PR", "8L"), construção
# ("XL", "FR", "TL", "SL", "LT") e letra da lateral ("OWL", "RWL", "WL" — letra
# branca/contornada, não é marca).
TECH = re.compile(
    r"^(\d{2,3}[A-Za-z]\d?|\d{2,3}/\d{2,3}[A-Za-z]?|\d{1,2}PR|\d{1,2}L|XL|FR|TL|TT|SL|LT|RWL|OWL|WL|-)$", re.I)

# Palavras que acompanham a marca e não são modelo ("JK TIRE").
BRAND_FILLER = {"TIRE", "TIRES", "TYRE"}

# Posição e aplicação do pneu: ficam no modelo, mas nunca são a marca. Quando
# a marca não está no dicionário, ela é a primeira palavra que sobra — e em
# "1000-20 DIR CENTELLA CR600" e "235/75 R17.5 DIR KAPSEN" essa palavra era
# "DIR" (direcional). Se TODAS as palavras forem destas, vale a primeira, como
# antes ("1300 24 AGRICOLA").
# "MIS" é o misto da Itabuna ("215/75 R17.5 MIS PIRELLI FG01" saía com marca
# MIS); "AGRICOLA", "COMUM" e "QUADRICICLO" são a aplicação que a Itabuna
# escreve antes da marca ("PNEU AGRICOLA ... ALLIANCE", "PNEU COMUM 1000-20
# TRA CENTELLA") — sem eles aqui, a aplicação virava a marca.
NOT_BRAND = {"DIR", "DIRECIONAL", "TRA", "TRACAO", "TRAÇÃO", "MISTO", "MIS",
             "EMPILHADEIRA", "AGRICOLA", "COMUM", "QUADRICICLO",
             # Tipo de banda do pneu agrícola ("12PR R1 AL324") e NHS ("Non-Highway
             # Service", pneu fora de estrada: "600/9 NHS GRIPMASTER"), não marca.
             "R1", "R2", "R3", "R4", "NHS"}

def fnum(v):
    return int(v) if float(v).is_integer() else round(v, 2)

def classify(desc):
    d = desc.upper()
    # "CAMARA DE AR 1000-20" (SAJ, Valença) e "CAMARA AR 1000 - 20" (Itabuna).
    if re.match(r"CAMARA\s+(?:DE\s+)?AR\b", d): return "CAMARA"
    if d.startswith("PROTETOR"): return "PROTETOR"
    if d.startswith("RODA"): return "RODA"
    if d.startswith("VALVULA"): return "VALVULA"
    if d.startswith("LONA"): return "LONA"
    return "PNEU"

# Ordem importa: do padrão mais específico para o mais genérico.
SIZE_RX = [
    # 165/70 R14 · 225/45 ZR17 · 215/75 R17.5 · 195/70 R15C · 175/80R14 · 185/60R14XL
    #
    # O espaço antes do "R" é opcional (`\s*`) e o aro termina em qualquer coisa
    # que não seja dígito: a Central Autocar escreve a medida grudada
    # ("175/80R14") e ainda cola o XL no aro ("185/60R14XL"). Com `\s+` e `\b`,
    # esses dois casos saíam SEM MEDIDA, e a palavra "PNEU" acabava virando a
    # marca do produto. O XL fica de fora da medida de propósito: é indicação de
    # carga reforçada, não aro, e o filtro de termos técnicos já o remove.
    # O "C" de carga comercial às vezes vem solto depois do aro ("195 R14 C"):
    # ele entra na medida, mas só quando é uma palavra inteira — senão o C de
    # "R15 CROSSWIND" seria comido e sobraria "ROSSWIND" no modelo.
    (re.compile(r"\b(\d{3}/\d{2})\s*(Z?R)\s?(\d{2}(?:\.\d)?C?)(?![\d.])(?:\s(C)\b)?", re.I),
     lambda m: f"{m[1]} {m[2].upper()}{m[3].upper()}{(m[4] or '').upper()}"),
    # 205/50-10 (carrinho de golfe): sem esta linha caía no "50-10" abaixo.
    (re.compile(r"\b(\d{3}/\d{2})-(\d{2})\b"), lambda m: f"{m[1]}-{m[2]}"),
    # 195 R14C · 195 R14 · 185 R14LT · 195 R14 C
    (re.compile(r"\b(\d{3})\s+R(\d{2}C?)(?![\d.])(?:\s(C)\b)?", re.I),
     lambda m: f"{m[1]} R{m[2].upper()}{(m[3] or '').upper()}"),
    # 31X10.50 R15LT (polegada)
    (re.compile(r"\b(\d{2})X(\d{1,2}\.\d{2})\s+R(\d{2})(LT)?\b", re.I), lambda m: f"{m[1]}X{m[2]} R{m[3]}{(m[4] or '').upper()}"),
    # 24X10-11 · 24X8.00 - 12 (quadriciclo). A Itabuna escreve com espaço em
    # volta do X ("24 x 10 -11"): sem o \s*, sobrava a medida "10-11".
    (re.compile(r"\b(\d{2})\s*X\s*(\d+(?:\.\d+)?)\s*-\s*(\d{2})\b", re.I), lambda m: f"{m[1]}X{m[2]}-{m[3]}"),
    # 12.5/80 R18 · 12.5/80R18 (agrícola radial). Antes caía em nenhum padrão e
    # o produto saía sem medida, com a medida inteira no modelo.
    (re.compile(r"\b(\d{1,2}\.\d)/(\d{2})\s*R\s?(\d{2})\b", re.I), lambda m: f"{m[1]}/{m[2]} R{m[3]}"),
    # 12.5/80-18 (agrícola)
    (re.compile(r"\b(\d{1,2}\.\d)/(\d{2})-(\d{2})\b"), lambda m: f"{m[1]}/{m[2]}-{m[3]}"),
    # 19.5L - 24 · 16.9L-30 (agrícola de base larga: o L faz parte da medida)
    (re.compile(r"\b(\d{1,2}\.\d)L\s*-\s*(\d{2})\b", re.I), lambda m: f"{m[1]}L-{m[2]}"),
    # 12.4-24 · 18.4-30 · 7.00-12 · 8.25-15 · 9.5-24 · 17.5 - 25
    (re.compile(r"\b(\d{1,2}\.\d{1,2})\s*-\s*(\d{1,2}(?:\.\d)?)\b"), lambda m: f"{m[1]}-{m[2]}"),
    # 1000-20 · 1400 - 24 · 14-17.5 · 750-16LT
    (re.compile(r"\b(\d{2,4})\s*-\s*(\d{2}(?:\.\d)?)(LT)?\b", re.I), lambda m: f"{m[1]}-{m[2]}{(m[3] or '').upper()}"),
    # 7.50 X 16 · 700 X 15
    (re.compile(r"\b(\d{1,4}(?:\.\d{2})?)\s+X\s+(\d{2})\b", re.I), lambda m: f"{m[1]}-{m[2]}"),
    # 1300 24
    (re.compile(r"^(\d{4})\s+(\d{2})\b"), lambda m: f"{m[1]} {m[2]}"),
    # 650.10 (empilhadeira, = 6.50-10): o ERP troca o hífen por ponto. Só no
    # começo da descrição, que é onde a medida fica — sem esta linha o produto
    # saía sem medida e com a marca "650.10".
    (re.compile(r"^(\d{3})\.(\d{2})\b"), lambda m: f"{m[1]}-{m[2]}"),
    # 750/16 · 900/20 · 1000/20 · 600/9
    (re.compile(r"\b(\d{3,4}/\d{1,2})\b"), lambda m: m[1]),
]

def extract_size(text):
    for rx, fmt in SIZE_RX:
        m = rx.search(text)
        if m:
            return fmt(m), (text[:m.start()] + " " + text[m.end():]).strip()
    return "", text

def split_tire(desc, flags):
    # Aro com vírgula ("295/80 R22,5") e aro cortado pelo ERP ("295/80 R22."):
    # sem isto a medida saía "R22" e o ",5" (ou o "R22." inteiro) ia para o
    # modelo ou virava a marca. Só aro de caminhão termina em ".5".
    desc = re.sub(r"\b(R\s?\d{2}),(\d)\b", r"\1.\2", desc)
    fixed = re.sub(r"\bR(17|19|22|24)\.(?=\s|$)", r"R\1.5", desc)
    if fixed != desc:
        flags.append("aro cortado pelo ERP (completado com .5)")
        desc = fixed
    # Aro sumido: "PNEU 235/75.5 DIR ECOPLUS" (Itabuna) é 235/75 R17.5. Perfil
    # 75 de caminhão leve é aro 17.5; perfil 80 é aro 22.5. Fora disso, não
    # adivinha — sai sem medida e o alerta manda conferir.
    m = re.search(r"\b(\d{3})/(75|80)\.5\b", desc)
    if m:
        aro = "17.5" if m[2] == "75" else "22.5"
        desc = desc[:m.start()] + f"{m[1]}/{m[2]} R{aro}" + desc[m.end():]
        flags.append(f"aro faltando no ERP ({m[0]} → {m[1]}/{m[2]} R{aro}) — conferir")
    # Letra de velocidade solta do índice de carga ("143/141 J") e lonas
    # quebradas no fim ("J 1 8" = 18 lonas): sobravam no modelo como "J 1 8".
    # Só as letras de pneu de carga (J a M) — "149/146 X MULTI" é modelo.
    desc = re.sub(r"\b(\d{2,3}/\d{2,3})\s+([JKLM])(?=\s|$)", r"\1\2", desc)
    desc = re.sub(r"(\d{2,3}/\d{2,3}[JKLM])\s+(\d)\s(\d)$", r"\1", desc)
    # Lonas por extenso ("28 LONAS", "16 LONAS"): é o mesmo que "28PR" — fica
    # só na descrição. E "12PRL2" (lonas grudadas na banda L2) vira "12PR L2",
    # para o 12PR sair do modelo e o L2 ficar.
    desc = re.sub(r"\b(\d{1,2})\s+(?:LONAS?|PR)\b", r"\1PR", desc, flags=re.I)
    desc = re.sub(r"\b(\d{1,2}PR)([A-Z]\d)\b", r"\1 \2", desc, flags=re.I)
    size, rest = extract_size(desc)
    # Recapado da Itabuna: "PNEU REFORMADO 275 APOLLO 5223" — só a largura.
    if not size:
        m = re.search(r"\bREFORMADO\s+(\d{3})\b", rest, re.I)
        if m:
            size, rest = m.group(1), (rest[:m.start(1)] + rest[m.end(1):]).strip()
    # Medida repetida pelo ERP ("215/75 R17.5 R17.5 TRA…"): some só a palavra
    # IGUAL ao aro já extraído — "R26" do Bridgestone é nome de modelo e fica.
    rim = re.search(r"R(\d{2}(?:\.\d)?)C?$", size)
    dup_rim = f"R{rim.group(1)}" if rim else None
    words = []
    for w in rest.split():
        if dup_rim and w.upper() == dup_rim:
            continue
        # "16LONAS": número de lonas grudado — fica só na descrição. Sem isto a
        # regra do índice grudado abaixo partia em "16L" + "ONAS".
        if re.fullmatch(r"\d{1,2}LONAS?", w, re.I):
            continue
        # "85VEVOXX": índice de velocidade grudado na marca.
        g = re.fullmatch(r"(\d{2,3}[A-Z])([A-Z]{3,})", w, re.I)
        words.extend([g[1], g[2]] if g else [TYPOS.get(w.upper(), w)])

    # A Central Autocar começa TODA descrição com a palavra "PNEU" ("PNEU
    # 225/70R17 DUNLOP"). Sem tirá-la, ela sobrava no modelo de 74 produtos
    # ("PNEU MH01 EASY") e, nos que não têm marca conhecida, virava a própria
    # marca. Os outros relatórios começam pela medida, então aqui não muda nada.
    if words and words[0].upper() in ("PNEU", "PNEUS"):
        words.pop(0)

    # Truncamento no fim da descrição: "(9" solto, "C30 Z" / "C30 ZMA" (Zmax),
    # "A/T COM" (Comforser), "A/T C" / "M/T C".
    if words and re.fullmatch(r"\(\d*", words[-1]):
        words.pop(); flags.append("descrição cortada pelo ERP")
    if len(words) >= 2 and words[-2].upper() == "C30" and words[-1].upper() in ("Z", "ZMA"):
        words[-1] = "ZMAX"; flags.append("descrição cortada pelo ERP")
    if words and words[-1].upper() == "COM" and "A/T" in [w.upper() for w in words]:
        words[-1] = "COMFORSER"; flags.append("descrição cortada pelo ERP")
    if len(words) >= 2 and words[-1].upper() == "C" and words[-2].upper() in ("A/T", "M/T"):
        words.pop(); flags.append("descrição cortada pelo ERP")
    # "235/60 R18 107W CONMX SUVSP10 XL SPEED": SPEEDMAX cortado no fim. Só no
    # FIM da descrição — no meio, "SPEED MAX" separado já é tratado abaixo.
    if words and words[-1].upper() == "SPEED":
        words[-1] = "SPEEDMAX"
        flags.append("descrição cortada pelo ERP")
        flags.append("marca pela palavra cortada SPEED (Speedmax) — conferir")
    # "175/70 R14 LT 6PR 95/93S MAXIMUS M1 MAX": MAXTREK cortado no fim. Só com
    # MAXIMUS na mesma descrição — "MAX" sozinho não é marca nenhuma.
    if len(words) >= 2 and words[-1].upper() == "MAX" and "MAXIMUS" in [w.upper() for w in words]:
        words[-1] = "MAXTREK"
        flags.append("descrição cortada pelo ERP")
    if any(w.upper() in ("MAXTRE", "XBR", "XB", "AUTOGREE", "COMFORSE", "COMFORS", "COMFOR", "COMFO",
                         "GRIPMASTE", "DOVROA", "DOVRO", "DOVR") for w in words):
        flags.append("descrição cortada pelo ERP")

    upper = [w.upper() for w in words]
    joined = " ".join(upper)
    brand = ""

    # 1. Linha que manda na marca (Altimax/Grabber → General Tire).
    for rx, canon, drop in PRIORITY_IMPLIES:
        if re.search(rx, joined):
            brand = canon
            words = [w for w in words if w.upper() not in drop]
            break

    # 2. Palavras grudadas da Continental.
    if not brand:
        for i, w in enumerate(words):
            g = GLUED_CONTI.match(w)
            if g:
                brand = "CONTINENTAL"
                words[i] = w[g.start(1):].upper()
                break

    # 3. Marcas de duas palavras.
    if not brand:
        up = [w.upper() for w in words]
        for a, b, canon in TWO_WORD:
            if a in up and b in up and up.index(b) == up.index(a) + 1:
                brand = canon
                i = up.index(a)
                words = words[:i] + words[i + 2:]
                break
        else:
            if "BLACK" in up and "ARROW" in up:
                brand = "BLACKARROW"
                words = [w for w in words if w.upper() not in ("BLACK", "ARROW")]

    # 4. Palavra de marca do dicionário.
    if not brand:
        for i, w in enumerate(words):
            canon = ALIAS.get(w.upper())
            if canon:
                brand = canon
                if w.upper() == "SPM":
                    flags.append("marca pela abreviação SPM (Speedmax) — conferir")
                words = words[:i] + words[i + 1:]
                break

    # 5. Linha de pneu que denuncia a marca.
    if not brand:
        joined = " ".join(w.upper() for w in words)
        for rx, canon in MODEL_IMPLIES:
            if re.search(rx, joined):
                brand = canon; flags.append(f"marca deduzida pela linha do pneu ({canon})")
                break

    if brand in UNSURE:
        flags.append(f"marca provável ({brand}) — conferir")

    # SAJPN marca pneu vindo da loja SAJ — não é modelo.
    if any(w.upper() == "SAJPN" for w in words):
        words = [w for w in words if w.upper() != "SAJPN"]; flags.append("veio da SAJ (etiqueta SAJPN)")

    model_words = [w for w in words if not TECH.match(w) and w.upper() not in BRAND_FILLER]
    model = " ".join(model_words).upper().strip()
    if not brand:
        if model_words:
            i = next((k for k, w in enumerate(model_words) if w.upper() not in NOT_BRAND), 0)
            brand = model_words[i].upper()
            model = " ".join(model_words[:i] + model_words[i + 1:]).upper()
        flags.append("marca não identificada — conferir")
    return size, brand, model

def split_other(desc, category, flags):
    d = desc.upper().strip()
    if category == "CAMARA":
        # O ERP da Itabuna escreve "CAMARA AR" e separa a referência com "|".
        prefix = re.match(r"CAMARA\s+(?:DE\s+)?AR\b", d)
        rest = d[prefix.end():].replace("|", " ").strip()
        # Da mais específica para a mais genérica. A versão anterior aceitava
        # só uma casa decimal: "10.00 - 20" virava medida "10.0" e "0 20" ia
        # parar no modelo.
        cam_rx = [
            (r"(\d{3,4}X\d{1,2})\s*/\s*(\d{3,4}X\d{1,2})", lambda m: f"{m[1]}/{m[2]}"),      # 600X9/650X10 (serve nas duas)
            (r"(\d{1,2}\.\d)/(\d{2})\s*-\s*(\d{2})", lambda m: f"{m[1]}/{m[2]}-{m[3]}"),      # 12.5/80 - 18
            (r"(\d{3}/\d{2})\s*R\s?(\d{2}(?:\.\d)?)", lambda m: f"{m[1]} R{m[2]}"),           # 275/80 R22.5
            (r"(\d{1,2}\.\d{1,2})\s*R\s?(\d{2})", lambda m: f"{m[1]} R{m[2]}"),                # 11.00 R22
            (r"(\d{1,2}\.\d{1,2})\s*-\s*(\d{1,2}(?:\.\d)?)", lambda m: f"{m[1]}-{m[2]}"),      # 10.00 - 20 · 9.5-24
            (r"\b(\d{1,2})\s*-\s*(\d{2}\.\d)(?!\d)", lambda m: f"{m[1]}-{m[2]}"),               # 10-16.5 · 12 - 16.5
            (r"(\d{3,4})\s*X\s*(\d{2})", lambda m: f"{m[1]}X{m[2]}"),                          # 1100X22
            (r"(\d{3,4})\s*-\s*(\d{2})", lambda m: f"{m[1]}-{m[2]}"),                          # 750 - 18
            (r"(\d{1,2}\.\d)/(\d{2})", lambda m: f"{m[1]}/{m[2]}"),                            # 14.9/24
            (r"(\d{3,4}/\d{2})", lambda m: m[1]),                                              # 750/16
        ]
        size, model = "", rest
        for rx, fmt in cam_rx:
            m = re.search(rx, rest)
            if m:
                size = fmt(m)
                model = (rest[:m.start()] + " " + rest[m.end():]).strip()
                break
        return size, "CAMARA DE AR", re.sub(r"\s+", " ", model).strip(" -")
    if category == "PROTETOR":
        # O resto da descrição vira modelo: três "PROTETOR ARO 25" diferentes
        # (ECOBOR RADIAL, 520MM, 430mm) não podem ficar idênticos no catálogo.
        # "ARO 16", "ARO 12-16" e — na Itabuna — "ARO - 16".
        m = re.search(r"ARO\s*(?:-\s*)?(\d{1,2}(?:\.\d)?)(?:\s*-\s*(\d{2}))?", d)
        if m:
            aro = str(int(m.group(1))) if m.group(1).isdigit() else m.group(1)
            size = f"ARO {aro}-{m.group(2)}" if m.group(2) else f"ARO {aro}"
        else:
            m = re.search(r"\bR(\d{1,2})\b", d)
            size = f"ARO {int(m.group(1))}" if m else ""
        model = (d[:m.start()] + " " + d[m.end():]) if m else d
        model = model.replace("PROTETOR", "", 1)
        return size, "PROTETOR", re.sub(r"\s+", " ", model).strip()
    if category in ("VALVULA", "LONA"):
        return "", category, d[len(category):].strip()
    # RODA: "275/22.5", "ARO 17.5", "RODA 275 10 FUROS", "RODA RAIADA 295".
    m = re.search(r"(\d{3}/\d{2}\.\d)", d)
    if m:
        size = m.group(1)
    else:
        m = re.search(r"ARO\s*(\d{2}(?:\.\d)?)", d)
        if m:
            size = f"ARO {m.group(1)}"
        else:
            m = re.search(r"\b(\d{2}\.\d)\b(?!\d)", d)
            if m:
                size = f"ARO {m.group(1)}"                          # "SPEEDMAX 17.5 6 FUROS"
            else:
                # "RODA 275 10 FUROS" e — na Itabuna — "RODA FERRO 275 - 08 FUROS",
                # "RODA FERRO 295 - RAIADA".
                m = re.search(r"\b(\d{3})\b(?=\s*-?\s*\d{1,2}\s*(?:F\b|FUROS))", d) or \
                    re.search(r"\b(\d{3})\b(?=\s*-?\s*RAIADA)", d) or \
                    re.search(r"RODA\s+(\d{3})\b", d) or re.search(r"\b(\d{3})\s*$", d)
                size = m.group(1) if m else ""
                # A largura do pneu diz o aro da roda de caminhão: 215 é 17.5
                # (215/75 R17.5); 275, 295 e 315 são 22.5. Gravada como
                # "275/22.5", que é como o sistema reconhece roda de caminhão
                # (linha Carga). Larguras que servem em mais de um aro ficam como estão.
                if size in RODA_ARO:
                    size = f"{size}/{RODA_ARO[size]}"
    model = d.replace("RODA", "", 1)
    if m:
        model = model.replace(m.group(0) if m.group(0).startswith("ARO") else m.group(1), "", 1)
        # "FERRO 275 - 08 FUROS" sem a largura vira "FERRO - 08 FUROS": o traço
        # que separava a largura da furação sai junto.
        model = re.sub(r"\s+-\s+(?=\d|RAIADA)", " ", model)
    return size, "RODA", re.sub(r"\s+", " ", model).strip(" -").strip()

RODA_ARO = {"215": "17.5", "235": "17.5", "275": "22.5", "295": "22.5", "315": "22.5"}

items, report = [], []
for r in rows:
    flags = []
    desc = r["descricao"].strip()
    cat = classify(desc)
    if cat == "PNEU":
        size, brand, model = split_tire(desc, flags)
    else:
        size, brand, model = split_other(desc, cat, flags)
    # Referência só é anomalia quando tem cara de preço ("910,00"). Um código
    # de fornecedor ("1000836") é dado de verdade e vai para as observações.
    ref_is_price = bool(r["referencia"]) and bool(re.fullmatch(r"[\d.]+,\d{2}", r["referencia"]))
    if ref_is_price:
        flags.append(f"campo Referência do ERP com \"{r['referencia']}\" (parece preço digitado no lugar errado)")
    if r["varejo"] == 0 and r["atacado"] == 0:
        flags.append("SEM PREÇO no ERP — vai aparecer sem valor no catálogo")
    if EH_LISTAGEM and r["varejo"] >= 1000:
        flags.append("preço de 4 dígitos: o ERP corta o último centavo na impressão "
                     f"(R$ {r['varejo']:,.2f} — confirmado pelo total do relatório)")

    if PRICE_MODE == "atacado_vista":
        cash, inst = r["atacado"], r["varejo"]
    elif PRICE_MODE == "menor_vista":
        # Zero é "sem preço" no ERP, não o menor preço.
        both = [p for p in (r["varejo"], r["atacado"]) if p > 0]
        cash, inst = (min(both), max(both)) if both else (0, 0)
        if r["varejo"] > 0 and r["atacado"] > 0 and r["atacado"] < r["varejo"]:
            flags.append(f"Atacado ({r['atacado']:,.2f}) MENOR que o Varejo ({r['varejo']:,.2f}), "
                         "ao contrário dos outros — confira o preço")
        elif (r["varejo"] > 0) != (r["atacado"] > 0):
            flags.append("só um dos dois preços preenchido no ERP — à vista e a prazo iguais")
    else:
        cash, inst = r["varejo"], r["varejo"]

    items.append({
        "sku": f"{PREFIX}-{r['codigo']}",
        "brand": brand,
        "model": model,
        "size": size or "—",
        "quantity": int(r["saldo"]),
        "priceCash": fnum(cash),
        "priceInstallment": fnum(inst),
        "price": fnum(cash),
        # O "Modelo 3 - Custo, Preço e Margem" imprime o custo de cada produto.
        # Os outros relatórios não têm a coluna: aí `custo` não existe e fica 0
        # ("custo não informado", ver costPrice em types.ts) — nunca inventar.
        "costPrice": fnum(r.get("custo", 0)),
        "notes": f"Estoque {STORE} — relatório {REPORT_NAME} de {report_date}. Código no ERP: {r['codigo']}"
                 + (f". Referência: {r['referencia']}" if r["referencia"] and not ref_is_price else ""),
        "description": desc
    })
    report.append({"codigo": r["codigo"], "cat": cat, "size": size, "brand": brand, "model": model, "flags": flags, "desc": desc, "qty": int(r["saldo"]), "cash": cash, "inst": inst})

# ── Cabeçalho do arquivo: o que o sistema precisa para SINCRONIZAR ────
def iso_emissao(data_hora):
    """'14/10/2026 08:17' → '2026-10-14T08:17:54-03:00' (segundos e fuso do PDF)."""
    try:
        dt = datetime.strptime(f"{data_hora}:{REPORT_TIME['segundos']}", "%d/%m/%Y %H:%M:%S")
        return dt.replace(tzinfo=PDF_TZ).isoformat()
    except ValueError:
        return ""

# Só um relatório da loja INTEIRA autoriza zerar o que não veio nele. Um
# relatório tirado com "Grupo: PNEUS" zeraria todas as câmaras, protetores e
# rodas da loja. Saldo "Positivos" ou "Todos": nos dois, quem não aparece não
# tem saldo no ERP. A Listagem de Produtos não imprime os filtros — na dúvida,
# não zera.
_f = {k: v.upper() for k, v in FILTROS.items()}
COMPLETO = (not EH_LISTAGEM and _f.get("Grupo") == "TODOS" and _f.get("Marca") == "TODAS"
            and _f.get("Saldo") in ("POSITIVOS", "TODOS"))

report_meta = {
    "system": REPORT_NAME,
    "issuedAt": report_date,
    "issuedAtISO": iso_emissao(report_date),
    "store": STORE,
    "prefix": PREFIX,
    "sourceFile": os.path.basename(PDF),
    "products": len(items),
    "units": int(round(sum(r["saldo"] for r in rows))),
    "totalRetail": tot.get("varejo", tot.get("valor")),
    "totalWholesale": tot.get("atacado", tot.get("valor")),
    "filters": FILTROS,
    "complete": COMPLETO,
    # --substituir-custo: o custo do relatório SUBSTITUI o que a loja já tem
    # (em vez da regra padrão, que só preenche produto sem custo). Para
    # relatórios de custo confiáveis, quando a loja pede para trocar o custo
    # inteiro pela foto do ERP.
    "replaceCost": "--substituir-custo" in sys.argv,
    "footerVerified": True,
    "generatedAt": datetime.now(PDF_TZ).isoformat(timespec="seconds"),
}
if not report_meta["issuedAtISO"]:
    print("Não achei a data/hora de emissão no relatório — nada foi gravado. Sem ela o sistema não "
          "consegue separar o que foi movimentado antes e depois do relatório.")
    sys.exit(1)

io.open(OUT, "w", encoding="utf-8", newline="\n").write(
    json.dumps({"report": report_meta, "items": items}, ensure_ascii=False, indent=2) + "\n")
print(f"Relatório de {report_date} ({report_meta['issuedAtISO']}) · filtros {FILTROS or '—'} · "
      + ("cobre a loja inteira (pode zerar o que não veio)" if COMPLETO
         else "NÃO cobre a loja inteira — o sistema não vai zerar o que faltar"))

# ── Análise ─────────────────────────────────────────────────────────
cats = Counter(x["cat"] for x in report)
units = Counter()
for x in report: units[x["cat"]] += x["qty"]
print("== CATEGORIAS ==")
for c in ("PNEU", "CAMARA", "PROTETOR", "RODA", "VALVULA", "LONA"):
    if not cats[c]: continue
    print(f"  {c:<9} {cats[c]:>3} produtos  {units[c]:>3} un")
print(f"  total     {len(report):>3} produtos  {sum(units.values()):>3} un")

print("\n== MARCAS (pneus) ==")
bc = Counter(); bu = Counter()
for x in report:
    if x["cat"] == "PNEU": bc[x["brand"]] += 1; bu[x["brand"]] += x["qty"]
for b, n in bc.most_common(): print(f"  {b:<14} {n:>3} produtos  {bu[b]:>3} un")

print("\n== ALERTAS ==")
for x in report:
    if x["flags"]:
        print(f"  {x['codigo']:>4} {x['desc'][:44]:<44} → " + "; ".join(sorted(set(x["flags"]))))

print("\n== CONFERÊNCIA DA SEPARAÇÃO (amostra) ==")
for x in report:
    if x["codigo"] in ("433", "596", "622", "151", "3", "626", "360", "438", "129", "661", "576", "163", "64", "637", "437", "374"):
        print(f"  {x['codigo']:>4} medida={x['size']!r:<16} marca={x['brand']!r:<14} modelo={x['model']!r}")

# ── Diferença contra o arquivo anterior ─────────────────────────────
# É a prévia do que a sincronização vai fazer no sistema, se o estoque da loja
# lá ainda for o do arquivo anterior. (O botão mostra a conta exata, contra o
# saldo real de cada pneu, antes de gravar.)
def old_code(sku):
    m = re.match(rf"{PREFIX}-(\d+)", sku or ""); return m.group(1) if m else None
oldmap = {}
for o in old:
    c = old_code(o.get("sku"))
    if c: oldmap[c] = o
newmap = {x["codigo"]: x for x in report}
added = [c for c in newmap if c not in oldmap]
removed = [c for c in oldmap if c not in newmap]
changed = [(c, oldmap[c]["quantity"], newmap[c]["qty"]) for c in newmap if c in oldmap and int(oldmap[c]["quantity"]) != newmap[c]["qty"]]
print(f"\n== DIFERENÇA CONTRA O ARQUIVO ANTERIOR ({len(oldmap)} produtos, {sum(int(o['quantity']) for o in oldmap.values())} un) ==")
print(f"  novos no PDF: {len(added)} produtos, {sum(newmap[c]['qty'] for c in added)} un")
for c in added: print(f"    + {c:>4} {newmap[c]['qty']:>2} un  {newmap[c]['desc']}")
print(f"  saíram (estavam antes, não estão no PDF): {len(removed)} produtos, {sum(int(oldmap[c]['quantity']) for c in removed)} un")
for c in removed: print(f"    - {c:>4} {int(oldmap[c]['quantity']):>2} un  {oldmap[c].get('description','')}")
print(f"  quantidade mudou: {len(changed)}")
for c, a, b in changed: print(f"    ~ {c:>4} {a:>2} → {b:>2} un  {newmap[c]['desc']}")

cents = lambda v: round(float(v or 0), 2)
precos = [(c, oldmap[c], newmap[c]) for c in newmap if c in oldmap and
          (cents(oldmap[c].get("priceCash")), cents(oldmap[c].get("priceInstallment"))) !=
          (cents(newmap[c]["cash"]), cents(newmap[c]["inst"]))]
print(f"  preço mudou: {len(precos)}")
for c, o, n in precos:
    print(f"    $ {c:>4} à vista {cents(o.get('priceCash')):>9,.2f} → {cents(n['cash']):>9,.2f}"
          f" · a prazo {cents(o.get('priceInstallment')):>9,.2f} → {cents(n['inst']):>9,.2f}  {n['desc']}")

# A descrição reeditada no ERP muda a separação de marca/modelo deste arquivo,
# mas a sincronização NÃO reescreve marca, modelo e medida de produto que já
# existe — eles podem ter sido corrigidos à mão no sistema. Ficam listados
# aqui (e na prévia do botão) para quem quiser ajustar.
descr = [(c, oldmap[c].get("description", ""), newmap[c]["desc"]) for c in newmap
         if c in oldmap and oldmap[c].get("description", "") != newmap[c]["desc"]]
print(f"  descrição mudou no ERP: {len(descr)}")
for c, a, b in descr: print(f"    ✎ {c:>4} {a!r} → {b!r}")
