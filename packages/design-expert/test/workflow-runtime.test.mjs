import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

test('真实图片流程按需查找方法，并限制重生、提前评审和通过后重复评审', async t => {
  const engine = fileURLToPath(new URL('../../../vendor/ohmyagent/', import.meta.url))
  const skills = fileURLToPath(new URL('../skills/', import.meta.url))
  const temp = await mkdtemp(join(tmpdir(), 'monkeyai-workflow-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const source = join(temp, 'image_test.go')
  // Overlay 同时运行真实专家包、SkillSearch/Skill 工具与引擎，不向子模块写测试文件。
  await writeFile(source, String.raw`package tools

import (
 "context"
 "encoding/json"
 "os"
 "path/filepath"
 "strings"
 "testing"
 "github.com/chaitin/ohmyagent/internal/skills"
)

const imageGenerate = "mcp__monkey_media__media_generate_image"
const imageJury = "mcp__monkey_canvas__design_jury_submit"

var imageRegistry = func() *ToolRegistry {
 registry := NewToolRegistry()
 for _, entry := range []struct { server, namespace string; names []string }{
  {"monkeyai_browser", "monkey_browser", []string{
   "browser_tabs", "browser_research", "browser_builtin_open", "browser_open_tab",
   "browser_close_tab", "browser_upload_files", "browser_file_inputs", "browser_upload",
   "browser_download", "browser_downloads", "browser_cancel_download", "browser_frames",
   "browser_dialogs", "browser_handle_dialog", "browser_snapshot", "browser_screenshot",
   "browser_navigate", "browser_click", "browser_hover", "browser_drag", "browser_select",
   "browser_evaluate", "browser_recover", "browser_read", "browser_fill",
   "browser_press_key", "browser_scroll", "browser_wait",
  }},
  {"monkeyai-canvas", "monkey_canvas", []string{
   "canvas_get_document", "canvas_get_selection", "canvas_capture_preview",
   "design_jury_submit", "canvas_create_image",
  }},
  {"monkeyai-media", "monkey_media", []string{"media_generate_image"}},
 } {
  for _, name := range entry.names {
   registry.RegisterDynamic(&aliasedTool{
    modelName: "mcp__" + entry.namespace + "__" + name,
    policyName: "mcp__" + entry.server + "__" + name,
   })
  }
 }
 return registry
}()

func guardImageTool(runtime *skills.WorkflowRuntime, name string) error {
 return runtime.GuardTool(imageRegistry.PolicyName(name))
}

func bundledImageRuntime(t *testing.T) (*skills.WorkflowRuntime, *skills.Catalog) {
 t.Helper()
 root := os.Getenv("MONKEYAI_TEST_SKILLS")
 dirs, err := os.ReadDir(root)
 if err != nil { t.Fatal(err) }
 var entries []skills.Skill
 for _, dir := range dirs {
  if !dir.IsDir() { continue }
  path := filepath.Join(root, dir.Name())
  body, err := os.ReadFile(filepath.Join(path, "SKILL.md"))
  if os.IsNotExist(err) { continue }
  if err != nil { t.Fatal(err) }
  entries = append(entries, skills.Skill{Name: dir.Name(), Directory: path, Description: dir.Name(), Body: string(body)})
 }
 entries = append(entries, skills.Skill{Name:"banner-method", Description:"Banner hierarchy", Body:"Banner method original body"})
 catalog := skills.NewCatalogFromSkills(entries)
 runtime, err := skills.NewWorkflowRuntime(catalog, filepath.Join(t.TempDir(), "skills"))
 if err != nil { t.Fatal(err) }
 if err := runtime.Invoke("canvas-workflow"); err != nil { t.Fatal(err) }
 if _, err := runtime.SelectRoute("image"); err != nil { t.Fatal(err) }
 for _, name := range []string{"poster-design", "html-design", "banner-method"} {
  if err := runtime.Invoke(name); err == nil { t.Fatal("method loaded before subject confirmation", name) }
 }
 if err := guardImageTool(runtime, imageGenerate); err == nil { t.Fatal("generation before confirmation") }
 if _, err := runtime.CompleteStep("delivery confirmed", "", "ready"); err != nil { t.Fatal(err) }
 if runtime.WorkflowStepSnapshot() != "resolve-subject" { t.Fatal("subject gate skipped") }
 if err := guardImageTool(runtime, imageGenerate); err == nil { t.Fatal("generation before subject resolution") }
 if _, err := runtime.CompleteStep("subject uniquely resolved", "", "ready"); err != nil { t.Fatal(err) }
 for _, name := range []string{"poster-design", "html-design", "reference-image-style"} {
  if strings.Contains(runtime.Guidance(), "# Skill: " + name + string(rune(10))) { t.Fatal("unselected method automatically loaded", name) }
 }
 return runtime, catalog
}

func TestBundledImageBrowserPolicy(t *testing.T) {
 _, catalog := bundledImageRuntime(t)
 dir := filepath.Join(t.TempDir(), "skills")
 runtime, err := skills.NewWorkflowRuntime(catalog, dir)
 if err != nil { t.Fatal(err) }
 if err := runtime.Invoke("canvas-workflow"); err != nil { t.Fatal(err) }
 if _, err := runtime.SelectRoute("image"); err != nil { t.Fatal(err) }
 for _, step := range []string{"understand", "resolve-subject", "review-round-1", "next-image"} {
  if runtime.WorkflowStepSnapshot() != step { t.Fatal("unexpected step", runtime.WorkflowStepSnapshot()) }
  restored, err := skills.NewWorkflowRuntime(catalog, dir)
  if err != nil { t.Fatal(err) }
  if restored.WorkflowStepSnapshot() != step { t.Fatal("step was not restored") }
  for _, current := range []*skills.WorkflowRuntime{runtime, restored} {
   browserCount := 0
   for _, tool := range imageRegistry.All() {
    if !strings.HasPrefix(tool.Name(), "mcp__monkey_browser__") { continue }
    browserCount++
    for _, name := range []string{tool.Name(), tool.(PolicyNamer).PolicyName()} {
     if err := guardImageTool(current, name); err != nil { t.Fatal(name, err) }
    }
   }
   if browserCount != 28 { t.Fatal("browser fixture incomplete", browserCount) }
   for _, name := range []string{
    "mcp__monkey_canvas__canvas_get_document", "mcp__monkey_canvas__canvas_get_selection",
   } {
    if err := guardImageTool(current, name); err != nil { t.Fatal(err) }
   }
   for _, name := range []string{
    "mcp__monkeyai_browser_extra__browser_tabs", "mcp__other__browser_tabs",
    "mcp__monkey_browser_extra__browser_tabs", "mcp__monkey_browser__unregistered", imageGenerate,
    "mcp__monkey_canvas__canvas_create_image", "Write", "Edit", "Bash",
   } {
    if err := guardImageTool(current, name); err == nil { t.Fatal("observation allowed", name) }
   }
  }
  switch step {
  case "understand":
   _, err = runtime.CompleteStep("delivery confirmed", "", "ready")
  case "resolve-subject":
   if _, err := runtime.CompleteStep("subject resolved", "", "ready"); err != nil { t.Fatal(err) }
   if err := guardImageTool(runtime, imageJury); err == nil { t.Fatal("early review allowed") }
   if err := guardImageTool(runtime, imageGenerate); err != nil { t.Fatal(err) }
   if err := guardImageTool(runtime, imageGenerate); err == nil { t.Fatal("generation limit bypassed by model name") }
   if err := guardImageTool(runtime, "mcp__monkeyai-media__media_generate_image"); err == nil { t.Fatal("generation limit bypassed by legacy name") }
   _, err = runtime.CompleteStep("committed", "", "committed")
  case "review-round-1":
   if err := guardImageTool(runtime, "mcp__monkey_canvas__canvas_capture_preview"); err != nil { t.Fatal(err) }
   if err := guardImageTool(runtime, imageJury); err != nil { t.Fatal(err) }
   _, err = runtime.ObserveToolResultWithGuidance(imageJury, "{\"passed\":true}")
  }
  if err != nil { t.Fatal(err) }
 }
}

func TestBundledImageCreationSkills(t *testing.T) {
 for _, mode := range []string{"flat", "layered", "missing-method"} {
  t.Run(mode, func(t *testing.T) {
   runtime, catalog := bundledImageRuntime(t)
   if mode != "flat" {
    query := "banner"
    if mode == "missing-method" { query = "no-such-design-method" }
    input, _ := json.Marshal(map[string]string{"query":query})
    result, err := NewSkillSearchTool(catalog).Execute(context.Background(), input, nil)
    if err != nil { t.Fatal(err) }
    if mode == "layered" {
     if !strings.Contains(result.Content, "banner-method") || !strings.Contains(result.Content, "available: true") { t.Fatal("available Banner method was not discovered") }
     body, err := NewSkillTool(catalog, runtime).Execute(context.Background(), json.RawMessage("{\"skill\":\"banner-method\"}"), nil)
     if err != nil || !strings.Contains(body.Content, "Banner method original body") { t.Fatal("discovered method did not load", err) }
     if _, err := NewSkillTool(catalog, runtime).Execute(context.Background(), json.RawMessage("{\"skill\":\"html-design\"}"), nil); err != nil { t.Fatal(err) }
    } else if !strings.Contains(result.Content, "No skills matching") { t.Fatal("missing lookup was fabricated as available") }
   }
   if runtime.WorkflowStepSnapshot() != "create-artifact" { t.Fatal("method loading changed step") }
   if err := runtime.Invoke("ppt-designer"); err == nil { t.Fatal("another workflow replaced current workflow") }
   if err := guardImageTool(runtime, imageJury); err == nil { t.Fatal("review allowed before committed step") }
   if err := guardImageTool(runtime, imageGenerate); err != nil { t.Fatal(err) }
   if err := guardImageTool(runtime, imageGenerate); err == nil { t.Fatal("second generation allowed before review") }
   if _, err := runtime.CompleteStep("node actually committed", "", "committed"); err != nil { t.Fatal(err) }
   if runtime.WorkflowStepSnapshot() != "review-round-1" { t.Fatal("review not entered immediately") }
   if err := guardImageTool(runtime, imageGenerate); err == nil { t.Fatal("generation allowed during review") }
   if err := guardImageTool(runtime, "Write"); err == nil { t.Fatal("modification allowed during review") }
   if _, err := runtime.CompleteStep("invented pass", "", "passed"); err == nil { t.Fatal("manual pass bypassed Host result") }
   if err := runtime.GuardComplete(); err == nil { t.Fatal("completion allowed before review") }
   if err := guardImageTool(runtime, imageJury); err != nil { t.Fatal(err) }
   if _, err := runtime.ObserveToolResultWithGuidance(imageJury, "{\"passed\":true}"); err != nil { t.Fatal(err) }
   if runtime.WorkflowStepSnapshot() != "next-image" { t.Fatal("passed review did not advance automatically") }
   if err := guardImageTool(runtime, imageJury); err == nil { t.Fatal("extra review after pass") }
   if err := guardImageTool(runtime, imageGenerate); err == nil { t.Fatal("regeneration after pass") }
   if _, err := runtime.CompleteStep("all requested images done", "", "complete"); err != nil { t.Fatal(err) }
   if _, err := runtime.CompleteStep("truthful delivery", "", "completed"); err != nil { t.Fatal(err) }
   if err := runtime.GuardComplete(); err != nil { t.Fatal(err) }
  })
 }
 t.Run("failed-rounds", func(t *testing.T) {
  runtime, _ := bundledImageRuntime(t)
  for round := 1; round <= 3; round++ {
   if err := guardImageTool(runtime, imageGenerate); err != nil { t.Fatal(err) }
   if _, err := runtime.CompleteStep("committed", "", "committed"); err != nil { t.Fatal(err) }
   if _, err := runtime.ObserveToolResultWithGuidance(imageJury, "{\"passed\":false}"); err != nil { t.Fatal(err) }
   if round < 3 && !strings.HasPrefix(runtime.WorkflowStepSnapshot(), "revise-") { t.Fatal("failed review did not enter revision") }
  }
  if runtime.WorkflowStepSnapshot() != "next-image" { t.Fatal("third failure did not stop") }
  if err := guardImageTool(runtime, imageJury); err == nil { t.Fatal("fourth review allowed") }
  if _, err := runtime.CompleteStep("next requested image", "", "more"); err != nil { t.Fatal(err) }
  if err := guardImageTool(runtime, imageGenerate); err != nil { t.Fatal("next item generation budget not reset", err) }
 })
 t.Run("unavailable-review", func(t *testing.T) {
  runtime, _ := bundledImageRuntime(t)
  if _, err := runtime.CompleteStepWithToolAvailability("committed", "", "committed", func(string) bool { return false }); err != nil { t.Fatal(err) }
  if runtime.WorkflowStepSnapshot() != "deliver" { t.Fatal("unavailable review trapped workflow") }
 })
 t.Run("failed-generation", func(t *testing.T) {
  runtime, _ := bundledImageRuntime(t)
  if err := guardImageTool(runtime, imageGenerate); err != nil { t.Fatal(err) }
  if err := guardImageTool(runtime, imageGenerate); err == nil { t.Fatal("uncertain paid request automatically replayed") }
  if _, err := runtime.CompleteStep("failed request; no fabricated result", "", "unverified"); err != nil { t.Fatal(err) }
  if runtime.WorkflowStepSnapshot() != "deliver" { t.Fatal("failed production cannot truthfully report") }
 })
}
`)
  const overlay = join(temp, 'overlay.json')
  await writeFile(overlay, JSON.stringify({ Replace: {
    [join(engine, 'internal/tools/monkeyai_image_regression_test.go')]: source,
  } }))
  const result = spawnSync('go', [
    'test', '-overlay', overlay, './internal/tools', '-run', '^TestBundledImage', '-count=1', '-v',
  ], { cwd: engine, env: { ...process.env, MONKEYAI_TEST_SKILLS: skills }, encoding: 'utf8', timeout: 120_000 })
  assert.equal(result.status, 0, [result.error?.message, result.stdout, result.stderr].filter(Boolean).join('\n'))
  const output = result.stdout
  assert.match(output, /--- PASS: TestBundledImageCreationSkills/)
  assert.match(output, /--- PASS: TestBundledImageBrowserPolicy/)
})
