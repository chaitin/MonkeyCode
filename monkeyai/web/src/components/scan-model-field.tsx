import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { Iconfont } from "@/components/iconfont"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { api } from "@/lib/api"
import { getModelIconName } from "@/lib/model-utils"

type SystemModel = {
  id: string
  model_id: string
  display_name: string
  kind?: "text" | "image" | "video" | "embedding"
  ownership_type: "system" | "user"
  enabled: boolean
}

type ModelsResponse = {
  models: SystemModel[]
}

export function ScanModelField({
  id,
  modelId,
  onChange,
  disabled,
}: {
  id: string
  modelId: string
  onChange: (id: string) => void
  disabled: boolean
}) {
  const { t } = useTranslation()
  const label = (key: string) => t("pages.skills.securityScan." + key)
  const [models, setModels] = useState<SystemModel[]>([])
  const [modelsLoading, setModelsLoading] = useState(true)
  const [modelsFailed, setModelsFailed] = useState(false)
  const [modelsRevision, setModelsRevision] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    api<ModelsResponse>("/api/admin/v1/models?ownership_type=system", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then(({ models }) => {
        if (controller.signal.aborted) return
        const available = models.filter(
          (m) =>
            m.ownership_type === "system" &&
            (m.kind ?? "text") === "text" &&
            m.enabled
        )
        setModels(available)
        onChange(available[0]?.id ?? "")
      })
      .catch(() => {
        if (!controller.signal.aborted) setModelsFailed(true)
      })
      .finally(() => {
        if (!controller.signal.aborted) setModelsLoading(false)
      })
    return () => controller.abort()
  }, [modelsRevision, onChange])
  const retryModels = () => {
    setModelsFailed(false)
    setModelsLoading(true)
    setModelsRevision((revision) => revision + 1)
  }

  const modelItems = models.map((model) => ({
    value: model.id,
    label: (
      <span className="flex min-w-0 items-center gap-2">
        <Iconfont className="size-4" name={getModelIconName(model.model_id)} />
        <span className="truncate">{model.display_name || model.model_id}</span>
      </span>
    ),
  }))
  return (
    <Field data-invalid={modelsFailed}>
      <FieldLabel htmlFor={id}>{label("model")}</FieldLabel>
      <Select
        disabled={
          modelsLoading || modelsFailed || models.length === 0 || disabled
        }
        items={modelItems}
        value={modelId || null}
        onValueChange={(value) => {
          if (typeof value !== "string" || value === modelId) return
          onChange(value)
        }}
      >
        <SelectTrigger aria-invalid={modelsFailed} id={id} className="w-full">
          <SelectValue
            placeholder={
              modelsLoading ? label("modelsLoading") : label("modelPlaceholder")
            }
          />
        </SelectTrigger>
        <SelectContent alignItemWithTrigger={false}>
          <SelectGroup>
            {modelItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {modelsFailed ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <FieldError className="min-w-0 flex-1">
            {label("modelsError")}
          </FieldError>
          <Button type="button" variant="outline" onClick={retryModels}>
            {label("retry")}
          </Button>
        </div>
      ) : modelsLoading ? (
        <FieldDescription>{label("modelsLoading")}</FieldDescription>
      ) : models.length === 0 ? (
        <FieldDescription>{label("noModels")}</FieldDescription>
      ) : null}
    </Field>
  )
}
