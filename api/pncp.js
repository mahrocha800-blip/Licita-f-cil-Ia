
export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({
      error: "Método não permitido."
    });
  }

  const uf = (req.query.uf || "BA").toString().toUpperCase().slice(0, 2);
  const palavra = (req.query.palavra || "").toString().trim().slice(0, 100);
  const pagina = Math.max(1, parseInt(req.query.pagina, 10) || 1);

  // PNCP: contratações com proposta aberta. dataFinal = hoje + 60 dias.
  const hoje = new Date();
  const fim = new Date(hoje);
  fim.setDate(fim.getDate() + 60);
  const fmt = (d) =>
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(
      d.getDate()
    ).padStart(2, "0")}`;

  const params = new URLSearchParams({
    dataInicial: fmt(hoje),
    dataFinal: fmt(fim),
    pagina: String(pagina),
    tamanhoPagina: "10",
  });
  if (uf) params.set("uf", uf);
  if (palavra) params.set("palavraChave", palavra);

  const url = `https://pncp.gov.br/api/consulta/v1/contratacoes/proposta?${params.toString()}`;

  try {
    const resposta = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "LicitaFacilIA/1.0 (contato via site)",
      },
    });

    if (!resposta.ok) {
      return res.status(502).json({
        error:
          "O PNCP não respondeu agora (erro " +
          resposta.status +
          "). Tente novamente em alguns minutos ou use o link do portal oficial abaixo.",
        fonte: "https://pncp.gov.br/app/editais",
      });
    }

    const dados = await resposta.json();
    const itens = (dados.data || []).map((c) => ({
      objeto: c.objetoCompra,
      orgao: c.orgaoEntidade?.razaoSocial,
      municipio: c.unidadeOrgao?.municipioNome,
      uf: c.unidadeOrgao?.ufSigla,
      modalidade: c.modalidadeNome,
      valorEstimado: c.valorTotalEstimado,
      encerramentoProposta: c.dataEncerramentoProposta,
      numeroControle: c.numeroControlePNCP,
      linkEdital:
        "https://pncp.gov.br/app/editais?q=" +
        encodeURIComponent(c.numeroControlePNCP || ""),
    }));

    return res.status(200).json({
      total: dados.totalRegistros || 0,
      pagina: dados.pagina || pagina,
      totalPaginas: dados.totalPaginas || 1,
      fonte: "PNCP - Portal Nacional de Contratações Públicas",
      itens,
    });
  } catch (erro) {
    return res.status(502).json({
      error:
        "Não foi possível consultar o PNCP agora. Tente novamente em alguns minutos ou use o link do portal oficial abaixo.",
      fonte: "https://pncp.gov.br/app/editais",
    });
  }
}
