#!/usr/bin/env python3
# ─────────────────────────────────────────────────────────────────
# Cadastro inicial de uma loja a partir das tabelas do ERP — SEM saldo
#
#   python tools/cadastro-inicial.py <saida.json> <tabela1.json> [tabela2.json ...] [--mais-nova-vence]
#
# Exemplo (Itabuna Pneus — câmaras, protetores, rodas e pneus):
#   python tools/estoque-time-sistemas.py "TABELA CAMARAS DE AR.pdf" ITA cam.json "--loja=Itabuna pneus" --menor-a-vista
#   python tools/estoque-time-sistemas.py "TABELA PROTETOR.pdf"      ITA pro.json "--loja=Itabuna pneus" --menor-a-vista
#   python tools/estoque-time-sistemas.py "TABELA RODAS.pdf"         ITA rod.json "--loja=Itabuna pneus" --menor-a-vista
#   python tools/estoque-time-sistemas.py "TABELA ATUALIZADA 10.12.2026.pdf" ITA pne.json "--loja=Itabuna pneus" --menor-a-vista
#   python tools/estoque-time-sistemas.py "TABELA PNEUS---.pdf"      ITA pn2.json "--loja=Itabuna pneus" --menor-a-vista
#   python tools/cadastro-inicial.py frontend/src/itabuna_estoque.json cam.json pro.json rod.json pne.json pn2.json --mais-nova-vence
#
# Para quando a loja quer os PRODUTOS no sistema (código, medida, marca,
# modelo, descrição e preço), mas vai lançar o saldo e o custo depois, à mão.
#
#   • Junta as tabelas (cada uma já conferida contra o rodapé do relatório pelo
#     estoque-time-sistemas.py). Código repetido entre elas é recusado — a não
#     ser com --mais-nova-vence: aí as tabelas vão da MAIS ANTIGA para a mais
#     nova (na ordem dos argumentos) e a mais nova manda no cadastro (medida,
#     marca, modelo e descrição — o ERP às vezes corta a descrição e a tabela
#     seguinte vem inteira). Preço: se a mais nova traz UM preço só (o "Preço"
#     do Modelo 3 é o Varejo) e ele é um dos dois da anterior, o par à vista /
#     a prazo da anterior fica — senão o a prazo se perderia; se o preço mudou,
#     vale o novo.
#   • Quantidade 0 em todos. O CUSTO vem junto quando a tabela é do "Modelo 3 -
#     Custo, Preço e Margem" (as tabelas de pneu da Itabuna); nas tabelas sem a
#     coluna de custo ele fica 0 ("não informado"). Na junção, a tabela mais
#     nova manda no custo — mas custo 0 nunca apaga um custo já conhecido.
#   • Grava a LISTA PURA, sem o bloco "report": é esse formato que faz o botão
#     do sistema entrar no modo "só cadastrar o que falta". Ele cria o que não
#     existe e NUNCA mexe em saldo ou cadastro de produto que já existe. As
#     exceções são CUSTO e PREÇO: quem está sem custo recebe o custo do arquivo
#     (custo já preenchido nunca é sobrescrito) e o preço do arquivo substitui
#     o do sistema (preço 0 não apaga). Clicar de novo depois que a loja lançou
#     as quantidades não zera nada.
# ─────────────────────────────────────────────────────────────────
import io, json, re, sys

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
NEWER_WINS = "--mais-nova-vence" in sys.argv
if len(ARGS) < 2:
    print("uso: cadastro-inicial.py <saida.json> <tabela1.json> [tabela2.json ...] [--mais-nova-vence]")
    sys.exit(2)

OUT, SOURCES = ARGS[0], ARGS[1:]
by_sku, order, origin = {}, [], {}
kept_pair, new_price, replaced = [], [], 0
kept_cost = 0
for src in SOURCES:
    data = json.load(io.open(src, encoding="utf-8"))
    report = data.get("report") or {} if isinstance(data, dict) else {}
    rows = data["items"] if isinstance(data, dict) else data
    for it in rows:
        sku = it["sku"]
        code = sku.split("-", 1)[1] if "-" in sku else sku
        ref = re.search(r"Referência: (.+)$", it.get("notes", ""))
        ref = ref.group(1).strip() if ref else ""
        notes = f"Tabela do ERP de {report.get('issuedAt', '?')} · código no ERP {code}"
        if ref and ref != "0":
            notes += f" · ref. {ref}"
        cost = float(it.get("costPrice") or 0)
        item = {
            **it,
            "quantity": 0,
            "costPrice": int(cost) if cost.is_integer() else round(cost, 2),
            "notes": notes
        }

        old = by_sku.get(sku)
        if old is not None:
            if not NEWER_WINS:
                print(f"CÓDIGO REPETIDO entre as tabelas: {sku} ({origin[sku]} e {src}) — nada foi gravado. "
                      "Use --mais-nova-vence se a tabela mais nova deve atualizar a anterior.")
                sys.exit(1)
            replaced += 1
            # Custo 0 é "não informado", não "custo zero": uma tabela sem a
            # coluna de custo (Modelo 1) não apaga o custo que a anterior trouxe.
            if item["costPrice"] <= 0 < old["costPrice"]:
                item["costPrice"] = old["costPrice"]
                kept_cost += 1
            single = item["priceCash"] == item["priceInstallment"]
            if single and item["priceCash"] in (old["priceCash"], old["priceInstallment"]) \
                    and old["priceInstallment"] != old["priceCash"]:
                item.update(priceCash=old["priceCash"], priceInstallment=old["priceInstallment"], price=old["price"])
                kept_pair.append(sku)
            elif (item["priceCash"], item["priceInstallment"]) != (old["priceCash"], old["priceInstallment"]):
                new_price.append(f"{sku}: {old['priceCash']}/{old['priceInstallment']} → "
                                 f"{item['priceCash']}/{item['priceInstallment']}  {item.get('description', '')}")
        else:
            order.append(sku)
        by_sku[sku] = item
        origin[sku] = src

items = [by_sku[s] for s in order]
io.open(OUT, "w", encoding="utf-8", newline="\n").write(json.dumps(items, ensure_ascii=False, indent=2) + "\n")
with_cost = sum(1 for it in items if it["costPrice"] > 0)
print(f"{len(items)} produtos gravados em {OUT} — quantidade 0, {with_cost} com custo, "
      "modo 'só cadastrar o que falta'.")
if replaced:
    print(f"  {replaced} códigos em mais de uma tabela: cadastro da mais nova; "
          f"{len(kept_pair)} mantiveram o par à vista/a prazo da anterior; {len(new_price)} com preço novo"
          + (f"; {kept_cost} mantiveram o custo da anterior" if kept_cost else "") + ":")
    for line in new_price:
        print("   $", line)
