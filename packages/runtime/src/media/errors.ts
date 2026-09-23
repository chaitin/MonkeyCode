export class MediaProviderError extends Error {
  readonly status?: number

  constructor(message: string, status?: number) {
    super(message)
    this.name = 'MediaProviderError'
    this.status = status
  }
}
