
export default async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({
      error: "Método não permitido."
    });
  }

  const uf = (req.query.uf || "BA").toString().toUpperCase().slice(0, 2);
  const palavra = (req.query.palavra || "").toString().trim().slice(0, 100);
  const municipio = (req.query.municipio || "").toString().trim().slice(0, 100);
  const modalidadeParam = (req.query.modalidade || "").toString().trim();
  const pagina = Math.max(1, parseInt(req.query.pagina, 10) || 1);

  // Códigos de modalidade do PNCP: 6 Pregão Eletrônico, 7 Pregão Presencial,
  // 8 Dispensa, 9 Inexigibilidade, 10 Credenciamento, 1 Concorrência.
  const MODALIDADES = {
    "pregao-eletronico": 6,
    "pregao-presencial": 7,
    dispensa: 8,
    inexigibilidade: 9,
    credenciamento: 10,
    concorrencia: 1,
  };
  const codigoModalidade =
    MODALIDADES[modalidadeParam.toLowerCase()] ||
    (Number(modalidadeParam) > 0 ? Number(modalidadeParam) : null);

  // PNCP: contratações com proposta aberta. dataFinal = hoje + 60 dias.
  const hoje = new Date();
  const fim = new Date(hoje);
  fim.setDate(fim.getDate() + 60);
  const fmt = (d) =>
    `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(
      d.getDate()
    ).padStart(2, "0")}`;

  const urlBase = "https://pncp.gov.br/api/consulta/v1/contratacoes/proposta";
  const headersPncp = {
    Accept: "application/json",
    "User-Agent": "LicitaFacilIA/1.0 (contato via site)",
  };
  const buscarPagina = async (p) => {
    const params = new URLSearchParams({
      dataInicial: fmt(hoje),
      dataFinal: fmt(fim),
      pagina: String(p),
      tamanhoPagina: "50",
    });
    if (uf) params.set("uf", uf);
    if (codigoModalidade) params.set("codigoModalidadeContratacao", String(codigoModalidade));
    const r = await fetch(`${urlBase}?${params.toString()}`, { headers: headersPncp });
    if (!r.ok) throw new Error("PNCP " + r.status);
    return r.json();
  };

  const normalizar = (s) =>
    (s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "");

  // Compatibilidade com MEI: valor estimado até R$ 81.000 (limite anual de
  // faturamento do MEI) e modalidade acessível a pequenos fornecedores.
  // É uma indicação, não uma garantia: cada edital tem suas próprias regras.
  function compatibilidade(c) {
    const valor = c.valorTotalEstimado;
    const mod = (c.modalidadeNome || "").toLowerCase();
    const modalidadeAcessivel =
      mod.includes("pregão eletrônico") ||
      mod.includes("dispensa") ||
      mod.includes("credenciamento");
    if (valor != null && valor <= 81000 && modalidadeAcessivel) {
      return {
        compativelMei: true,
        motivoMei:
          "Compatível com MEI: valor estimado de até R$ 81.000, dentro do limite anual de faturamento do MEI, e modalidade acessível a pequenos fornecedores. Confira o edital, pois cada licitação tem suas próprias regras.",
      };
    }
    if (valor != null && valor <= 81000) {
      return {
        compativelMei: true,
        motivoMei:
          "Compatível com MEI: valor estimado de até R$ 81.000, dentro do limite anual de faturamento do MEI. Confira o edital, pois cada licitação tem suas próprias regras.",
      };
    }
    return {
      compativelMei: false,
      motivoMei:
        valor != null
          ? "Valor estimado acima de R$ 81.000, o limite anual de faturamento do MEI. Pode valer a pena para ME ou EPP — confira o edital."
          : "Valor estimado não informado no PNCP. Verifique no edital se o valor cabe no seu faturamento.",
    };
  }

  try {
    // A busca por palavra/município é feita aqui, porque o PNCP nem sempre
    // filtra por palavra-chave. Quando há filtro, varremos 3 páginas em
    // paralelo para aumentar a chance de encontrar resultados.
    const precisaFiltrar = Boolean(palavra || municipio);
    const paginas = precisaFiltrar ? [pagina, pagina + 1, pagina + 2] : [pagina];
    const resultados = await Promise.all(paginas.map(buscarPagina));
    const dados = resultados[0];
    let lista = resultados.flatMap((d) => d.data || []);

    // O endpoint do PNCP nem sempre filtra por palavra-chave: filtramos aqui.
    if (palavra) {
      const p = normalizar(palavra);
      lista = lista.filter((c) => normalizar(c.objetoCompra).includes(p));
    }
    if (municipio) {
      const m = normalizar(municipio);
      lista = lista.filter((c) =>
        normalizar(c.unidadeOrgao?.municipioNome).includes(m)
      );
    }

    const agora = Date.now();
    const itens = lista.slice(0, 10).map((c) => {
      const comp = compatibilidade(c);
      const encerramento = c.dataEncerramentoProposta
        ? new Date(c.dataEncerramentoProposta)
        : null;
      const dias = encerramento
        ? Math.ceil((encerramento.getTime() - agora) / 86400000)
        : null;
      return {
        objeto: c.objetoCompra,
        orgao: c.orgaoEntidade?.razaoSocial,
        municipio: c.unidadeOrgao?.municipioNome,
        uf: c.unidadeOrgao?.ufSigla,
        modalidade: c.modalidadeNome,
        valorEstimado: c.valorTotalEstimado,
        encerramentoProposta: c.dataEncerramentoProposta,
        diasParaEncerrar: dias,
        compativelMei: comp.compativelMei,
        motivoMei: comp.motivoMei,
        numeroControle: c.numeroControlePNCP,
        linkEdital:
          "https://pncp.gov.br/app/editais?q=" +
          encodeURIComponent(c.numeroControlePNCP || ""),
      };
    });

    return res.status(200).json({
      total: dados.totalRegistros || 0,
      totalFiltrado: lista.length,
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
