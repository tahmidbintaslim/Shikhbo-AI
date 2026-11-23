export interface Message {
  readonly id: string
  readonly content: string
  readonly role: 'user' | 'assistant' | 'system'
  readonly timestamp: Date
  /** The note or page an answer came from, when the server knows it. */
  readonly source?: string
}
