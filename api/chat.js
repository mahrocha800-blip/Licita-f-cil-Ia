
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Método não permitido."
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    return res.status(500).json({
      error: "A chave da IA não está configurada."
    });
  }

  const { pergunta } = req.body || {};

  if (
    typeof pergunta !== "string" ||
    !pergunta.trim() ||
    pergunta.length > 4000
  ) {
    return res.status(400).json({
      error: "Digite uma pergunta válida de até 4.000 caracteres."
    });
  }

  try {
    const resposta = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: "Você é o Licita Fácil IA, assistente especializado em licitações públicas brasileiras. Oriente MEIs, microempresas e pequenos fornecedores em linguagem simples. Explique regras com cuidado, não invente leis, prazos ou editais. Diferencie orientação geral de exigências específicas de cada edital. Recomende conferir o edital e fontes oficiais."
            }]
          },
          contents: [{
            role: "user",
            parts: [{ text: pergunta.trim() }]
          }]
        })
      }
    );

    const dados = await resposta.json();

    if (!resposta.ok) {
      return res.status(502).json({
        error: "Não foi possível consultar a inteligência artificial."
      });
    }

    const texto =
      dados.candidates?.[0]?.content?.parts
        ?.map(parte => parte.text || "")
        .join("\n");

    if (!texto) {
      return res.status(502).json({
        error: "A IA não retornou uma resposta."
      });
    }

    return res.status(200).json({ resposta: texto });

  } catch (erro) {
    return res.status(500).json({
      error: "Erro ao conectar com a inteligência artificial."
    });
  }
}
