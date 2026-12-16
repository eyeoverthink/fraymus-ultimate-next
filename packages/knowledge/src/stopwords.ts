// The English stopword list from the stopword package (v3.1.5, MIT, (c) 2015-2022 Fergus McDowall),
// which the original admin used through removeStopwords(). Copied so keyword extraction matches it exactly.

export const ENGLISH_STOPWORDS: readonly string[] = [
  'about', 'after', 'all', 'also', 'am', 'an', 'and', 'another', 'any', 'are', 'as', 'at', 'be',
  'because', 'been', 'before', 'being', 'between', 'both', 'but', 'by', 'came', 'can', 'come',
  'could', 'did', 'do', 'each', 'for', 'from', 'get', 'got', 'has', 'had', 'he', 'have', 'her',
  'here', 'him', 'himself', 'his', 'how', 'if', 'in', 'into', 'is', 'it', 'like', 'make', 'many',
  'me', 'might', 'more', 'most', 'much', 'must', 'my', 'never', 'now', 'of', 'on', 'only', 'or',
  'other', 'our', 'out', 'over', 'said', 'same', 'should', 'since', 'some', 'still', 'such',
  'take', 'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this',
  'those', 'through', 'to', 'too', 'under', 'up', 'very', 'was', 'way', 'we', 'well', 'were',
  'what', 'where', 'which', 'while', 'who', 'with', 'would', 'you', 'your', 'a', 'i',
];

const SET = new Set(ENGLISH_STOPWORDS);

/** Same as stopword's removeStopwords(tokens): drops a token whose lower-cased form is listed. */
export function removeStopwords(tokens: string[]): string[] {
  return tokens.filter((t) => !SET.has(t.toLowerCase()));
}
