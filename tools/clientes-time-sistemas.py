#!/usr/bin/env python3
# ─────────────────────────────────────────────────────────────────
# Relatório de clientes do ERP (PDF) → JSON de carga do sistema
#
#   python tools/clientes-time-sistemas.py <clientes.pdf> <saida.json> [--loja=Nome]
#
# Exemplo (Itabuna Pneus, 16/12/2026):
#   python tools/clientes-time-sistemas.py clientes.pdf frontend/src/itabuna_clientes.json "--loja=Itabuna Pneus"
#
# Lê o relatório de clientes do Time Sistemas ("Cliente: <código> - <nome>
# Fantasia: ... CPF / CNPJ: ... Logradouro: ... Bairro: ... Cidade: ... - UF
# Telefone: ... Celular: ... Email: ... RG / IE: ...") e grava a lista que a
# aba Cadastros e Ajustes → Fornecedores e Clientes importa com o botão
# "Importar clientes do ERP".
#
# O que ele faz, e por quê:
#   • CONFERE contra o rodapé do próprio relatório ("Quantidade de clientes na
#     lista: N"). Se o número de blocos lidos não bate, para sem gravar nada.
#   • Junta nome quebrado em duas linhas ("... ANTHONNY AMERICO SILVA\nSOUZA")
#     e aparar espaços duplos.
#   • REPETIDO não vira dois cadastros: a mesma pessoa pode aparecer mais de
#     uma vez no ERP (mesmo CPF/CNPJ). Fica a primeira e as seguintes só
#     completam o que estiver vazio (telefone, e-mail, cidade). Sem CPF/CNPJ a
#     chave é o nome.
#   • Telefone: o celular manda (é o número do WhatsApp); o fixo, quando existe
#     e é outro número, fica anotado nas observações.
#   • Nome cortado em 200 caracteres, o limite que as regras do Firestore
#     aceitam.
#   • Nada de dado inventado: campo vazio no ERP fica vazio no JSON.
# ─────────────────────────────────────────────────────────────────
import io
import json
import re
import sys
from datetime import datetime, timezone, timedelta
from pypdf import PdfReader

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
STORE = next((a.split("=", 1)[1] for a in sys.argv[1:] if a.startswith("--loja=")), "")
if len(ARGS) < 2:
    print("uso: clientes-time-sistemas.py <clientes.pdf> <saida.json> [--loja=Nome]")
    sys.exit(2)
PDF, OUT = ARGS[0], ARGS[1]
TZ = timezone(timedelta(hours=-3))


def clean(value):
    return re.sub(r"\s+", " ", value or "").strip()


reader = PdfReader(PDF)
pages = [(p.extract_text() or "") for p in reader.pages]
text = "\n".join(pages)

# Rodapé/cabeçalho repetido em toda página: fora antes de separar os clientes.
issued_at = ""
m = re.search(r"(\d{2}/\d{2}/\d{4} \d{2}:\d{2}:\d{2}) - P.gina \d+ de \d+", text)
if m:
    issued_at = m.group(1)

text = re.sub(r"^\d{2}/\d{2}/\d{4} \d{2}:\d{2}:\d{2} - P.gina \d+ de \d+\s*$", "", text, flags=re.M)
text = re.sub(r"^Quantidade de clientes na lista:\s*\d+\s*$", "", text, flags=re.M)
text = re.sub(r"^Itabuna Pneus\s*$", "", text, flags=re.M)
text = re.sub(r"^ITABUNA PNEUS LTDA\s*$", "", text, flags=re.M)
text = re.sub(r"^RODOVIA BR 415.*$", "", text, flags=re.M)
text = re.sub(r"^Itabuna - BA\s*$", "", text, flags=re.M)
text = re.sub(r"^CNPJ: \d{14}\s*$", "", text, flags=re.M)
text = re.sub(r"^Telefone: \d{10,11} Celular: Email:\s*$", "", text, flags=re.M)

footer_total = None
m = re.search(r"Quantidade de clientes na lista:\s*(\d+)", "\n".join(pages))
if m:
    footer_total = int(m.group(1))

blocks = [b for b in re.split(r"(?=Cliente:\s)", text) if b.strip().startswith("Cliente:")]
print(f"clientes no rodapé: {footer_total} · blocos lidos: {len(blocks)}")
if footer_total is None or footer_total != len(blocks):
    print("NÃO CONFERE com o rodapé do relatório — nada foi gravado.")
    sys.exit(1)

rows, sem_nome = [], 0
for b in blocks:
    b = b.strip()
    m = re.match(r"Cliente:\s*([^-]+?)\s*-\s*(.*?)(?:Fantasia:|CPF\s*/\s*CNPJ:)", b, re.S)
    if not m:
        sem_nome += 1
        continue
    code = clean(m.group(1))
    name = clean(m.group(2))[:200]
    if not name:
        sem_nome += 1
        continue

    def field(pattern):
        found = re.search(pattern, b, re.S)
        return clean(found.group(1)) if found else ""

    fantasia = field(r"Fantasia:\s*(.*?)\s*CPF\s*/\s*CNPJ:")
    document = re.sub(r"\D", "", field(r"CPF\s*/\s*CNPJ:\s*([\d./-]*)"))
    address = field(r"Logradouro:\s*(.*?)\s*Bairro:")
    bairro = field(r"Bairro:\s*(.*?)\s*Cidade:")
    city_raw = field(r"Cidade:\s*(.*?)\s*-\s*[A-Z]{2}\b")
    uf = field(r"Cidade:\s*.*?\s*-\s*([A-Z]{2})\b")
    telefone = field(r"Telefone:\s*(.*?)\s*Celular:")
    celular = field(r"Celular:\s*(.*?)\s*Email:")
    email = field(r"Email:\s*(\S*)\s*RG\s*/\s*IE:")
    rg = field(r"RG\s*/\s*IE:\s*(.*)")

    phone = celular or telefone
    notes = []
    if code:
        notes.append(f"ERP #{code}")
    if bairro:
        notes.append(f"Bairro: {bairro}")
    if fantasia:
        notes.append(f"Fantasia: {fantasia}")
    if rg:
        notes.append(f"RG/IE: {rg}")
    if telefone and celular and re.sub(r"\D", "", telefone) != re.sub(r"\D", "", celular):
        notes.append(f"Tel. fixo: {telefone}")

    rows.append({
        "code": code,
        "name": name,
        "document": document,
        "phone": re.sub(r"\D", "", phone),
        "email": email,
        "address": address,
        "city": city_raw,
        "state": uf,
        "notes": " · ".join(notes),
    })

key_of = lambda r: r["document"] or "NOME:" + re.sub(r"\s+", " ", r["name"]).upper()
by_key, order, repeated, completed = {}, [], 0, 0
for r in rows:
    k = key_of(r)
    old = by_key.get(k)
    if old is None:
        by_key[k] = r
        order.append(k)
        continue
    repeated += 1
    for f in ("phone", "email", "address", "city", "state"):
        if not old[f] and r[f]:
            old[f] = r[f]
            completed += 1

customers = [by_key[k] for k in order]
data = {
    "source": {
        "system": "Time Sistemas",
        "store": STORE,
        "issuedAt": issued_at,
        "total": len(rows),
        "unique": len(customers),
        "sourceFile": PDF.replace("\\", "/").split("/")[-1],
        "generatedAt": datetime.now(TZ).isoformat(timespec="seconds"),
    },
    "customers": customers,
}
io.open(OUT, "w", encoding="utf-8", newline="\n").write(
    json.dumps(data, ensure_ascii=False, indent=2) + "\n")

com_doc = sum(1 for c in customers if c["document"])
com_tel = sum(1 for c in customers if c["phone"])
com_mail = sum(1 for c in customers if c["email"])
print(f"{len(customers)} clientes gravados em {OUT} (de {len(rows)} lidos; {repeated} repetidos juntados, "
      f"{completed} campos completados)")
print(f"  com CPF/CNPJ: {com_doc} · com telefone: {com_tel} · com e-mail: {com_mail} · sem nome: {sem_nome}")
if STORE:
    print(f"  loja de destino: {STORE}")
