// Imprime SÓ o relatório, em A4 deitado (o @page fica no index.css).
//
// Como funciona: copia o elemento do relatório para fora do app (um <div
// class="print-clone"> direto no <body>) e, só na impressão, tira o app do
// papel com `display: none` (regras no index.css).
//
// Por que não o jeito antigo: antes o app ficava só invisível
// (`visibility: hidden`) e continuava OCUPANDO ESPAÇO no papel. No Estoque
// Unificado, a tabela da tela (1.050 pneus, ~57 mil pixels de altura) virava
// centenas de folhas em branco depois do relatório — 608 folhas no teste de
// 04/12/2026, para um relatório de ~39.
const HOLDER_CLASS = "print-clone";
const BODY_CLASS = "printing-report";

export function printReport(source: HTMLElement | null): void {
  if (!source) return;

  // Sobra de uma impressão anterior (celular nem sempre avisa que acabou).
  document.querySelectorAll(`.${HOLDER_CLASS}`).forEach(n => n.remove());

  const holder = document.createElement("div");
  holder.className = HOLDER_CLASS;
  holder.appendChild(source.cloneNode(true));
  document.body.appendChild(holder);
  document.body.classList.add(BODY_CLASS);

  const done = () => {
    holder.remove();
    document.body.classList.remove(BODY_CLASS);
  };
  // Sem prazo fixo para limpar: no celular o window.print() não espera o
  // diálogo, e limpar cedo demais imprimia a tela errada. Na tela a cópia
  // nunca aparece (index.css), então deixá-la até o "afterprint" é inofensivo.
  window.addEventListener("afterprint", done, { once: true });
  window.print();
}
