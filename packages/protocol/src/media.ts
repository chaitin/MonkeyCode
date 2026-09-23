export type MediaModelProtocol = 'agnes' | 'grok'
export type MediaOperation = 'generate_image' | 'edit_image' | 'remove_background' | 'extract_layers' | 'upscale_image'

export interface MediaModelInput {
  display_name: string
  protocol: MediaModelProtocol
  model: string
  base_url: string
  api_key?: string
  operations: MediaOperation[]
  default_parameters?: Record<string, unknown>
}

export interface MediaModel extends Omit<MediaModelInput, 'api_key'> {
  id: string
  api_key_configured: boolean
}

export interface MediaModelDirectory {
  default_model_id: string | null
  all: MediaModel[]
}
