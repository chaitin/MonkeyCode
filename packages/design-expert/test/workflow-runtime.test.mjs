import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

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
 if err := runtime.GuardTool(imageGenerate); err == nil { t.Fatal("generation before confirmation") }
 if _, err := runtime.CompleteStep("delivery confirmed", "", "ready"); err != nil { t.Fatal(err) }
 if runtime.WorkflowStepSnapshot() != "resolve-subject" { t.Fatal("subject gate skipped") }
 if err := runtime.GuardTool(imageGenerate); err == nil { t.Fatal("generation before subject resolution") }
 if _, err := runtime.CompleteStep("subject uniquely resolved", "", "ready"); err != nil { t.Fatal(err) }
 for _, name := range []string{"poster-design", "html-design", "reference-image-style"} {
  if strings.Contains(runtime.Guidance(), "# Skill: " + name + string(rune(10))) { t.Fatal("unselected method automatically loaded", name) }
 }
 return runtime, catalog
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
   if err := runtime.GuardTool(imageJury); err == nil { t.Fatal("review allowed before committed step") }
   if err := runtime.GuardTool(imageGenerate); err != nil { t.Fatal(err) }
   if err := runtime.GuardTool(imageGenerate); err == nil { t.Fatal("second generation allowed before review") }
   if _, err := runtime.CompleteStep("node actually committed", "", "committed"); err != nil { t.Fatal(err) }
   if runtime.WorkflowStepSnapshot() != "review-round-1" { t.Fatal("review not entered immediately") }
   if err := runtime.GuardTool(imageGenerate); err == nil { t.Fatal("generation allowed during review") }
   if err := runtime.GuardTool("Write"); err == nil { t.Fatal("modification allowed during review") }
   if _, err := runtime.CompleteStep("invented pass", "", "passed"); err == nil { t.Fatal("manual pass bypassed Host result") }
   if err := runtime.GuardComplete(); err == nil { t.Fatal("completion allowed before review") }
   if err := runtime.GuardTool(imageJury); err != nil { t.Fatal(err) }
   if _, err := runtime.ObserveToolResultWithGuidance(imageJury, "{\"passed\":true}"); err != nil { t.Fatal(err) }
   if runtime.WorkflowStepSnapshot() != "next-image" { t.Fatal("passed review did not advance automatically") }
   if err := runtime.GuardTool(imageJury); err == nil { t.Fatal("extra review after pass") }
   if err := runtime.GuardTool(imageGenerate); err == nil { t.Fatal("regeneration after pass") }
   if _, err := runtime.CompleteStep("all requested images done", "", "complete"); err != nil { t.Fatal(err) }
   if _, err := runtime.CompleteStep("truthful delivery", "", "completed"); err != nil { t.Fatal(err) }
   if err := runtime.GuardComplete(); err != nil { t.Fatal(err) }
  })
 }
 t.Run("failed-rounds", func(t *testing.T) {
  runtime, _ := bundledImageRuntime(t)
  for round := 1; round <= 3; round++ {
   if err := runtime.GuardTool(imageGenerate); err != nil { t.Fatal(err) }
   if _, err := runtime.CompleteStep("committed", "", "committed"); err != nil { t.Fatal(err) }
   if _, err := runtime.ObserveToolResultWithGuidance(imageJury, "{\"passed\":false}"); err != nil { t.Fatal(err) }
   if round < 3 && !strings.HasPrefix(runtime.WorkflowStepSnapshot(), "revise-") { t.Fatal("failed review did not enter revision") }
  }
  if runtime.WorkflowStepSnapshot() != "next-image" { t.Fatal("third failure did not stop") }
  if err := runtime.GuardTool(imageJury); err == nil { t.Fatal("fourth review allowed") }
  if _, err := runtime.CompleteStep("next requested image", "", "more"); err != nil { t.Fatal(err) }
  if err := runtime.GuardTool(imageGenerate); err != nil { t.Fatal("next item generation budget not reset", err) }
 })
 t.Run("unavailable-review", func(t *testing.T) {
  runtime, _ := bundledImageRuntime(t)
  if _, err := runtime.CompleteStepWithToolAvailability("committed", "", "committed", func(string) bool { return false }); err != nil { t.Fatal(err) }
  if runtime.WorkflowStepSnapshot() != "deliver" { t.Fatal("unavailable review trapped workflow") }
 })
 t.Run("failed-generation", func(t *testing.T) {
  runtime, _ := bundledImageRuntime(t)
  if err := runtime.GuardTool(imageGenerate); err != nil { t.Fatal(err) }
  if err := runtime.GuardTool(imageGenerate); err == nil { t.Fatal("uncertain paid request automatically replayed") }
  if _, err := runtime.CompleteStep("failed request; no fabricated result", "", "unverified"); err != nil { t.Fatal(err) }
  if runtime.WorkflowStepSnapshot() != "deliver" { t.Fatal("failed production cannot truthfully report") }
 })
}
`)
  const overlay = join(temp, 'overlay.json')
  await writeFile(overlay, JSON.stringify({ Replace: {
    [join(engine, 'internal/tools/monkeyai_image_regression_test.go')]: source,
  } }))
  const output = execFileSync('go', [
    'test', '-overlay', overlay, './internal/tools', '-run', '^TestBundledImageCreationSkills$', '-count=1', '-v',
  ], { cwd: engine, env: { ...process.env, MONKEYAI_TEST_SKILLS: skills }, encoding: 'utf8', timeout: 120_000 })
  assert.match(output, /--- PASS: TestBundledImageCreationSkills/)
})
