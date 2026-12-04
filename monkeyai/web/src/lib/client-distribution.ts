export const distributionBase = "/api/admin/v1/client-distribution"
export type ClientPreview = {
  publisher_id: string
  version: string
  targets: string[]
  package_sha256: string
  revision: number
  destination: "instance" | "oss"
  oem_profile?: { product_name: string }
}
