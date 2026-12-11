#!/usr/bin/env python3
# ─────────────────────────────────────────────────────────────────
# Cadastro inicial de uma loja a partir das tabelas do ERP — SEM saldo
#
#   python tools/cadastro-inicial.py <saida.json> <tabela1.json> [tabela2.json ...]
#
# Exemplo (Itabuna Pneus, 10/12/2026 — câmaras, protetores, rodas e pneus):
#   python tools/estoque-time-sistemas.py "TABELA CAMARAS DE AR.pdf" ITA cam.json "--loja=Itabuna pneus" --menor-a-vista
#   python tools/estoque-time-sistemas.py "TABELA PROTETOR.pdf"      ITA pro.json "--loja=Itabuna pneus" --menor-a-vista
#   python tools/estoque-time-sistemas.py "TABELA RODAS.pdf"         ITA rod.json "--loja=Itabuna pneus" --menor-a-vista
#   python tools/estoque-time-sistemas.py "TABELA ATUALIZADA 10.12.2026.pdf" ITA pne.json "--loja=Itabuna pneus" --menor-a-vista
#   python tools/cadastro-inicial.py frontend/src/itabuna_estoque.json cam.json pro.json rod.json pne.json
#
# Para quando a loja quer os PRODUTOS no sistema (código, medida, marca,
# modelo, descrição e preço), mas vai lançar o saldo e o custo depois, à mão.
#
#   • Junta as tabelas (cada uma já conferida contra o rodapé do relatório pelo
#     estoque-time-sistemas.py) e recusa código repetido entre elas.
#   • Quantidade 0 e custo 0 ("não informado") em todos.
#   • Grava a LISTA PURA, sem o bloco "report": é esse formato que faz o botão
#     do sistema entrar no modo "só cadastrar o que falta". Ele cria o que não
#     existe e NUNCA mexe em saldo, preço ou cadastro de produto que já existe
#     — clicar de novo depois que a loja lançou as quantidades não zera nada.
# ─────────────────────────────────────────────────────────────────
import io, json, re, sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

if len(sys.argv) < 3:
    print("uso: cadastro-inicial.py <saida.json> <tabela1.json> [tabela2.json ...]")
    sys.exit(2)

OUT, SOURCES = sys.argv[1], sys.argv[2:]
items, seen = [], {}
for src in SOURCES:
    data = json.load(io.open(src, encoding="utf-8"))
    report = data.get("report") or {}
    rows = data["items"] if isinstance(data, dict) else data
    for it in rows:
        sku = it["sku"]
        if sku in seen:
            print(f"CÓDIGO REPETIDO entre as tabelas: {sku} ({seen[sku]} e {src}) — nada foi gravado.")
            sys.exit(1)
        seen[sku] = src
        code = sku.split("-", 1)[1] if "-" in sku else sku
        ref = re.search(r"Referência: (.+)$", it.get("notes", ""))
        ref = ref.group(1).strip() if ref else ""
        notes = f"Tabela do ERP de {report.get('issuedAt', '?')} · código no ERP {code}"
        if ref and ref != "0":
            notes += f" · ref. {ref}"
        items.append({**it, "quantity": 0, "costPrice": 0, "notes": notes})

io.open(OUT, "w", encoding="utf-8", newline="\n").write(json.dumps(items, ensure_ascii=False, indent=2) + "\n")
print(f"{len(items)} produtos gravados em {OUT} — quantidade 0, sem custo, modo 'só cadastrar o que falta'.")
