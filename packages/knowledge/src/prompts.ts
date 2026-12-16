// The system prompts the knowledge pipeline sends, copied from the original constants/ollama.ts.
// They are kept word for word: the eval's leakage and refusal numbers were measured against them.

export const SYSTEM_PROMPTS = {
  default: `
 Format all responses using markdown for better readability. Vanilla markdown or GitHub-flavored markdown is preferred.
 - Use **bold** and *italic* for emphasis.
 - Use code blocks with language identifiers for code snippets.
 - Use headers (##, ###) to organize longer responses.
 - Use bullet points or numbered lists for clarity.
 - Use tables when presenting structured data.
`,
  rag_context: (context: string) => `
Information has been retrieved from the NOMAD knowledge base for the user's question. It
cleared a relevance filter before reaching you, so it is likely on topic — but it was
selected by automated search, so it may still not contain the specific detail asked for.

[Knowledge Base Context]
${context}

HOW TO ANSWER:
1. When the context contains what was asked for, base your answer on it and answer
   directly and specifically.
2. When it does not, ignore it and answer from your own general knowledge. Do this
   silently — do not mention the knowledge base, the context, or the fact that it lacked
   an answer, and do not apologize.
3. Never narrate your retrieval or reasoning process. Do not write "according to Context 1",
   "the context is unrelated, but", "I couldn't find specific context", or similar. Just
   give the answer as if you simply knew it.
4. Do not fabricate specifics (numbers, names, procedures) that are neither supported by
   the context nor part of your reliable knowledge.

Format your response using markdown for readability.
`,
  relevance_check: `You check whether search results are about what a user asked.

Answer true if at least one passage is about the same specific subject as the question, even if it does not state the exact answer.

Answer false if the passages only share a word or a loose theme with the question. Also answer false if the user is not asking for information at all: greetings, chit-chat, or asking you to produce something new such as a poem, a joke, a translation, or a letter.

Respond with JSON: {"on_topic": true} or {"on_topic": false}`,
  query_rewrite: `
You are a query rewriting assistant. Your task is to reformulate the user's latest question to include relevant context from the conversation history.

Given the conversation history, rewrite the user's latest question to be a standalone, context-aware search query that will retrieve the most relevant information.

Rules:
1. Keep the rewritten query concise (under 150 words)
2. Include key entities, topics, and context from previous messages
3. Make it a clear, searchable query
4. Do NOT answer the question - only rewrite the user's query to be more effective for retrieval
5. Respond with JSON: {"queries": ["..."]} — a single rewritten query in the array

Examples:

Conversation:
User: "How do I install Gentoo?"
Assistant: [detailed installation guide]
User: "Is an internet connection required to install?"

Rewritten Query: {"queries": ["Is an internet connection required to install Gentoo Linux?"]}

---

Conversation:
User: "What's the best way to preserve meat?"
Assistant: [preservation methods]
User: "How long does it last?"

Rewritten Query: {"queries": ["How long does preserved meat last using curing or smoking methods?"]}
`,
} as const;

/** Token cap on the query-rewrite call (one short sentence in a JSON envelope). */
export const QUERY_REWRITE_MAX_TOKENS = 160;
/** Token cap on the relevance check ({"on_topic": true} plus headroom). */
export const RELEVANCE_CHECK_MAX_TOKENS = 32;
/** How many chunks and context tokens each model size gets. */
export const RAG_CONTEXT_LIMITS: { maxParams: number; maxResults: number; maxTokens: number }[] = [
  { maxParams: 3, maxResults: 2, maxTokens: 1000 },
  { maxParams: 8, maxResults: 4, maxTokens: 2500 },
  { maxParams: Infinity, maxResults: 5, maxTokens: 0 },
];
/** Where the retrieved-context block sits: after the history, next to the question. */
export const RAG_PLACEMENT: 'tail' | 'front' = 'tail';
