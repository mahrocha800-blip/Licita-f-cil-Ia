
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

  // Cache simples em memória (5 min) por UF + modalidade: evita refazer a
  // varredura lenta do PNCP a cada busca com palavra/município.
  const CACHE_TTL_MS = 5 * 60 * 1000;
  if (!globalThis.__pncpCache) globalThis.__pncpCache = new Map();
  const cacheKey = `${uf}|${codigoModalidade || ""}|${fmt(hoje)}`;
  const cacheHit = globalThis.__pncpCache.get(cacheKey);

  const buscarPagina = async (p) => {
    const params = new URLSearchParams({
      dataInicial: fmt(hoje),
      dataFinal: fmt(fim),
      pagina: String(p),
      tamanhoPagina: "50",
    });
    if (uf) params.set("uf", uf);
    if (codigoModalidade) params.set("codigoModalidadeContratacao", String(codigoModalidade));
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    try {
      const r = await fetch(`${urlBase}?${params.toString()}`, {
        headers: headersPncp,
        signal: ctrl.signal,
      });
      if (!r.ok) throw new Error("PNCP " + r.status);
      return r.json();
    } finally {
      clearTimeout(t);
    }
  };

  const normalizar = (s) =>
    (s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "");

  // ------------------------------------------------------------------
  // Compatibilidade com MEI — regra transparente, sem inventar CNAE.
  // "Compatível" só quando há evidência no objeto de atividade típica de
  // MEI, valor até R$ 81.000 e modalidade acessível. Sem evidência
  // suficiente, o resultado é "não confirmada", nunca uma garantia.
  // A verificação completa (CNAE exato e exigências do edital) só é
  // possível lendo o edital — use a Análise de edital do site.
  // ------------------------------------------------------------------
  const ATIVIDADES_MEI = [
    { chave: "limpeza", rotulo: "serviços de limpeza" },
    { chave: "merenda", rotulo: "alimentação / merenda" },
    { chave: "alimentacao", rotulo: "alimentação" },
    { chave: "lanche", rotulo: "alimentação / lanches" },
    { chave: "refeicao", rotulo: "alimentação / refeições" },
    { chave: "costura", rotulo: "costura / confecção" },
    { chave: "uniforme", rotulo: "confecção de uniformes" },
    { chave: "material de escritorio", rotulo: "material de escritório" },
    { chave: "material de limpeza", rotulo: "material de limpeza" },
    { chave: "papelaria", rotulo: "papelaria" },
    { chave: "jardinagem", rotulo: "jardinagem" },
    { chave: "manutencao predial", rotulo: "pequenos reparos / manutenção" },
    { chave: "reparo", rotulo: "pequenos reparos" },
    { chave: "pintura", rotulo: "pintura" },
    { chave: "marcenaria", rotulo: "marcenaria" },
    { chave: "transporte escolar", rotulo: "transporte escolar" },
    { chave: "fotocopia", rotulo: "cópias / impressão" },
    { chave: "impressao", rotulo: "impressão" },
    { chave: "grafica", rotulo: "serviços gráficos" },
    { chave: "hospedagem", rotulo: "hospedagem" },
    { chave: "beleza", rotulo: "serviços de beleza" },
    { chave: "artesanato", rotulo: "artesanato" },
    { chave: "panificacao", rotulo: "panificação" },
  ];
  const SINAIS_EXIGENCIA = [
    "engenharia",
    "obra",
    "construcao",
    "crea",
    "medicamento",
    "equipamento hospitalar",
    "servico de saude",
    "transporte de valores",
    "vigilancia armada",
  ];
  const AVISO_MEI =
    " Isto é uma indicação, não uma garantia. Confira o edital original antes de participar.";

  function compatibilidade(c) {
    const valor = c.valorTotalEstimado;
    const mod = (c.modalidadeNome || "").toLowerCase();
    const objeto = normalizar(c.objetoCompra);
    const modalidadeAcessivel =
      mod.includes("pregão eletrônico") ||
      mod.includes("dispensa") ||
      mod.includes("credenciamento");

    if (valor != null && valor > 81000) {
      return {
        statusMei: "incompativel",
        compativelMei: false,
        motivoMei:
          "Valor estimado acima de R$ 81.000, o limite anual de faturamento do MEI. Pode valer a pena para ME ou EPP — confira o edital." +
          AVISO_MEI,
      };
    }
    if (valor == null) {
      return {
        statusMei: "nao_confirmada",
        compativelMei: false,
        motivoMei:
          "Compatibilidade não confirmada: o valor estimado não foi informado no PNCP, então não dá para saber se cabe no limite anual do MEI (R$ 81.000)." +
          AVISO_MEI,
      };
    }
    const atividade = ATIVIDADES_MEI.find((a) => {
      // Palavra/frase inteira, não parte de outra palavra: "alimentação
      // automática de documentos" (scanner) não é alimentação.
      const re = new RegExp(`\\b${a.chave.replace(/ /g, "\\s+")}\\b`);
      if (!re.test(objeto)) return false;
      if (a.chave === "alimentacao" && objeto.includes("alimentacao automatica")) return false;
      return true;
    });
    const exigencia = SINAIS_EXIGENCIA.find((s) => objeto.includes(s));
    if (exigencia) {
      return {
        statusMei: "nao_confirmada",
        compativelMei: false,
        motivoMei:
          `Compatibilidade não confirmada: o objeto menciona "${exigencia}", que pode exigir registro profissional ou estrutura que o MEI não tem. ` +
          "Só o edital diz quais são as exigências de habilitação." +
          AVISO_MEI,
      };
    }
    if (atividade && modalidadeAcessivel) {
      return {
        statusMei: "compativel",
        compativelMei: true,
        motivoMei:
          `Compatível com MEI: o objeto é de ${atividade.rotulo}, atividade comum para MEI; o valor estimado (até R$ 81.000) cabe no limite anual do MEI; e a modalidade (${c.modalidadeNome}) é acessível a pequenos fornecedores.` +
          AVISO_MEI,
      };
    }
    if (atividade && !modalidadeAcessivel) {
      return {
        statusMei: "nao_confirmada",
        compativelMei: false,
        motivoMei:
          `Compatibilidade não confirmada: o objeto é de ${atividade.rotulo}, mas a modalidade (${c.modalidadeNome}) costuma ter exigências maiores para pequenos fornecedores.` +
          AVISO_MEI,
      };
    }
    return {
      statusMei: "nao_confirmada",
      compativelMei: false,
      motivoMei:
        "Compatibilidade não confirmada: pelo objeto não foi possível identificar a atividade nem o CNAE, então não dá para afirmar que é para MEI. Use a Análise de edital com o texto do edital para confirmar." +
        AVISO_MEI,
    };
  }

  const filtrar = (lista) => {
    let out = lista;
    if (palavra) {
      const termos = palavra.split(/\s+/).map(normalizar).filter(Boolean);
      out = out.filter((c) => {
        const obj = normalizar(c.objetoCompra);
        return termos.every((t) => obj.includes(t));
      });
    }
    if (municipio) {
      const m = normalizar(municipio);
      out = out.filter((c) =>
        normalizar(c.unidadeOrgao?.municipioNome).includes(m)
      );
    }
    return out;
  };

  try {
    const temFiltroLocal = Boolean(palavra || municipio);
    let totalNaBase = 0;
    let totalPaginasBase = 1;
    let listaFiltrada = [];
    let paginasVarridas = 0;
    let avisoBusca = null;

    if (temFiltroLocal) {
      // Varredura SEQUENCIAL (o PNCP bloqueou com 502 em paralelo e cada
      // página leva ~15-20 s): no máximo 3 páginas de 50, parando quando
      // já temos 10 resultados para exibir. Se uma página falhar por
      // lentidão, devolvemos o que já foi varrido em vez de dar erro.
      // O contador reflete o que foi encontrado na varredura.
      const MAX_PAGINAS = 3;
      const ALVO = 10;
      let base = cacheHit && Date.now() - cacheHit.quando < CACHE_TTL_MS
        ? cacheHit.registros
        : null;
      if (!base) {
        base = [];
        for (let p = 1; p <= MAX_PAGINAS; p++) {
          let dados;
          try {
            dados = await buscarPagina(p);
          } catch (e) {
            if (p === 1) throw e;
            break; // página lenta/bloqueada: usa o que já foi varrido
          }
          if (p === 1) {
            totalNaBase = dados.totalRegistros || 0;
            totalPaginasBase = dados.totalPaginas || 1;
          }
          base = base.concat(dados.data || []);
          paginasVarridas = p;
          if (filtrar(base).length >= ALVO) break;
          if (p >= totalPaginasBase) break;
        }
        globalThis.__pncpCache.set(cacheKey, { quando: Date.now(), registros: base, totalNaBase, totalPaginasBase });
      } else {
        totalNaBase = cacheHit.totalNaBase || 0;
        totalPaginasBase = cacheHit.totalPaginasBase || 1;
        paginasVarridas = Math.min(MAX_PAGINAS, totalPaginasBase);
      }
      listaFiltrada = filtrar(base);
      if (paginasVarridas < totalPaginasBase && listaFiltrada.length < ALVO) {
        avisoBusca = `Busca feita nas ${paginasVarridas} primeiras páginas do PNCP (de ${totalPaginasBase}). Pode haver mais oportunidades além das varridas — refine a palavra ou consulte o portal oficial.`;
      } else if (listaFiltrada.length === 0) {
        avisoBusca = `Nenhuma oportunidade encontrada nas ${paginasVarridas} primeiras páginas do PNCP com esses filtros. Tente outra palavra, outro município ou consulte o portal oficial.`;
      }
    } else {
      // Sem filtro local: uma página, como antes.
      const dados = await buscarPagina(pagina);
      totalNaBase = dados.totalRegistros || 0;
      totalPaginasBase = dados.totalPaginas || 1;
      listaFiltrada = dados.data || [];
      paginasVarridas = 1;
    }

    const agora = Date.now();
    const itens = listaFiltrada.slice(0, 10).map((c) => {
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
        statusMei: comp.statusMei,
        compativelMei: comp.compativelMei,
        motivoMei: comp.motivoMei,
        numeroControle: c.numeroControlePNCP,
        linkEdital:
          "https://pncp.gov.br/app/editais?q=" +
          encodeURIComponent(c.numeroControlePNCP || ""),
      };
    });

    return res.status(200).json({
      // total: oportunidades abertas na base (UF/modalidade), sem o filtro
      // local. totalFiltrado: o que a consulta com filtros realmente achou
      // — é este número que o site deve exibir quando há filtro.
      total: totalNaBase,
      totalFiltrado: temFiltroLocal ? listaFiltrada.length : totalNaBase,
      pagina,
      totalPaginas: totalPaginasBase,
      paginasVarridas,
      avisoBusca,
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
