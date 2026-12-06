/**
 * Tokenizer for both Latin and CJK text.
 *
 * Latin/digit runs become whole words. CJK runs have no spaces, so they become
 * unigrams plus bigrams: a query of 数据库 then matches a body containing
 * 数据库 without needing a segmenter or a dictionary.
 */
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]/u

/** True when the string contains at least one CJK character. */
export function hasCjk(text) {
  return CJK_RE.test(String(text ?? ''))
}

/**
 * Split text into ranked search terms.
 * @param text - raw text.
 * @returns lowercase latin tokens plus CJK unigrams and bigrams.
 */
export function tokenize(text) {
  const source = String(text ?? '').toLowerCase()
  if (source.length === 0) return []
  const tokens = []
  let latin = ''
  const flushLatin = () => {
    if (latin.length > 0) tokens.push(latin)
    latin = ''
  }
  // Walk code points, not UTF-16 units, so surrogate-pair CJK stays intact.
  for (const char of source) {
    if (CJK_RE.test(char)) {
      flushLatin()
      tokens.push(char)
      continue
    }
    if (/[\p{L}\p{N}]/u.test(char)) {
      latin += char
      continue
    }
    flushLatin()
  }
  flushLatin()

  // Bigrams join adjacent CJK unigrams; they carry most of the meaning.
  const bigrams = []
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const left = tokens[i]
    const right = tokens[i + 1]
    if (CJK_RE.test(left) && CJK_RE.test(right)) bigrams.push(left + right)
  }
  return [...tokens, ...bigrams]
}
