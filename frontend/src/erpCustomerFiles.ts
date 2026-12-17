import type { ErpCustomerFile } from "./types";
import itabunaClientesData from "./itabuna_clientes.json";

// Arquivos de CLIENTES do ERP embutidos no app (gerados por
// tools/clientes-time-sistemas.py).
//
// Módulo próprio para virar um pedaço próprio do build: são ~1,9 MB de JSON
// que só o administrador usa (botão "Importar clientes do ERP" em Cadastros e
// Ajustes). A PartiesManager o pede com import() só quando o botão é clicado,
// então o dono de loja e o vendedor nunca baixam este arquivo.
export const ERP_CUSTOMER_FILES: Record<string, ErpCustomerFile> = {
  itabuna: itabunaClientesData as ErpCustomerFile
};
