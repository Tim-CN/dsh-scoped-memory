/**
 * BM25 ranking over memory records.
 *
 * BM25 is used instead of raw substring matching because it discounts terms
 * that appear in every entry (idf) and stops a long body from outranking a
 * short, precise one (length normalisation). That is the difference between a
 * recall that surfaces the right memory and one that surfaces everything.
 */
import { tokenize } from './tokenize.js'

const K1 = 1.2
const B = 0.75
// One CJK character is a unigram; two or more is a bigram (or a latin word).
const CJK_ONLY = /^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\u3040-\u30ff]$/u

/** Build the term index consumed by {@link bm25}. */
export class Bm25Index {
  constructor() {
    this.documents = []
    this.postings = new Map()
    this.lengths = []
    this.averageLength = 0
  }

  /** Replace the indexed corpus. */
  build(documents) {
    this.documents = documents
    this.postings = new Map()
    this.lengths = []
    let total = 0
    documents.forEach((document, position) => {
      const tokens = tokenize(document.text)
      this.lengths.push(tokens.length)
      total += tokens.length
      for (const token of tokens) {
        const key = `${document.scope}\u0000${document.id}`
        let bucket = this.postings.get(token)
        if (bucket === undefined) {
          bucket = new Map()
          this.postings.set(token, bucket)
        }
        bucket.set(key, (bucket.get(key) ?? 0) + 1)
      }
    })
    this.averageLength = documents.length === 0 ? 0 : total / documents.length
    this.positions = new Map()
    documents.forEach((document, position) => {
      this.positions.set(`${document.scope}\u0000${document.id}`, position)
    })
    return this
  }

  /** Inverse document frequency of one term, floored so a rare term stays finite. */
  idf(term) {
    const bucket = this.postings.get(term)
    if (bucket === undefined) return 0
    const n = this.documents.length
    const df = bucket.size
    return Math.log(1 + (n - df + 0.5) / (df + 0.5))
  }

  /**
   * Score every document against a query.
   * @param query - free text.
   * @param options - `minScore` drops weak rows (default 0: keep any match).
   * @returns scored rows, highest first.
   */
  search(query, options = {}) {
    const minScore = Number.isFinite(options.minScore) ? options.minScore : 0
    const terms = tokenize(query)
    if (terms.length === 0 || this.documents.length === 0) return []
    // A lone CJK unigram carries almost no meaning: 数据库 in a query would
    // match any body containing 库, such as 仓库. Bigrams are the real signal, so
    // when any exist the unigrams are dropped outright rather than scored
    // weakly — a shared character is not evidence of a shared subject.
    const bigrams = terms.filter(term => !CJK_ONLY.test(term))
    const scoring = bigrams.length > 0 ? bigrams : terms
    const scores = new Map()
    const seen = new Set()
    for (const term of scoring) {
      // A repeated term must not multiply its own weight.
      if (seen.has(term)) continue
      seen.add(term)
      const bucket = this.postings.get(term)
      if (bucket === undefined) continue
      const idf = this.idf(term)
      for (const [key, frequency] of bucket) {
        const position = this.positions.get(key)
        if (position === undefined) continue
        const length = this.lengths[position] ?? 0
        const normalised = this.averageLength === 0
          ? 0
          : 1 - B + B * (length / this.averageLength)
        const score = idf * ((frequency * (K1 + 1)) / (frequency + K1 * normalised))
        scores.set(key, (scores.get(key) ?? 0) + score)
      }
    }
    return [...scores.entries()]
      .map(([key, score]) => {
        const position = this.positions.get(key)
        return { document: this.documents[position], score }
      })
      .filter(row => row.document !== undefined && row.score > minScore)
      .sort((a, b) => b.score - a.score)
  }
}
