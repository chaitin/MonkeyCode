import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

test('真实 workflow 运行时约束续改、导出回执、单向修复和交付登记', async t => {
  const engine = process.env.MONKEYAI_OHMYAGENT_SRC || fileURLToPath(new URL('../../../vendor/ohmyagent/', import.meta.url))
  const manifest = fileURLToPath(new URL('../skills/ppt-designer/workflow.json', import.meta.url))
  const temp = await mkdtemp(join(tmpdir(), 'pptx-workflow-runtime-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const source = join(temp, 'pptx_test.go')
  await writeFile(source, String.raw`package skills
import (
 "os"
 "strings"
 "testing"
)
const pptxExport = "mcp__monkeyai-canvas__canvas_export_pptx"
const pptxPrepare = "mcp__monkeyai-canvas__canvas_prepare_pptx"
const pptxPresent = "PresentFiles"

func pptxFlow(t *testing.T) *WorkflowRuntime {
 t.Helper()
 body,err:=os.ReadFile(os.Getenv("MONKEYAI_PPTX_WORKFLOW"));if err!=nil{t.Fatal(err)}
 catalog,dir:=writeWorkflowFixture(t,string(body))
 r,err:=NewWorkflowRuntime(catalog,dir);if err!=nil{t.Fatal(err)}
 if err=r.Invoke("workflow-root");err!=nil{t.Fatal(err)}
 if _,err=r.SelectRoute("create-deck");err!=nil{t.Fatal(err)}
 return r
}
func pptxComplete(t *testing.T,r *WorkflowRuntime,outcome string){
 t.Helper();if _,err:=r.CompleteStep("实际执行完成","",outcome);err!=nil{t.Fatal(err)}
}
func pptxRecord(t *testing.T,r *WorkflowRuntime,name string){
 t.Helper()
 if err:=r.GuardTool(name);err!=nil{t.Fatal(err)}
 if err:=r.RecordToolResultAtStep(r.WorkflowStepSnapshot(),name,true,nil);err!=nil{t.Fatal(err)}
}
func pptxAt(t *testing.T,r *WorkflowRuntime,step string){
 t.Helper();if !strings.HasSuffix(r.WorkflowStepSnapshot(),":"+step){t.Fatalf("want %s, got %s",step,r.WorkflowStepSnapshot())}
}
func pptxRevision(t *testing.T) *WorkflowRuntime {
 t.Helper();r:=pptxFlow(t)
 if err:=r.GuardTool(pptxExport);err==nil{t.Fatal("导出不能提前执行")}
 pptxComplete(t,r,"revise");pptxAt(t,r,"inspect-revision")
 if _,err:=r.CompleteStep("声称已读取","","ready");err==nil{t.Fatal("无真实画布读取也能继续")}
 pptxRecord(t,r,"mcp__monkeyai-canvas__canvas_get_document");pptxComplete(t,r,"ready")
 pptxRecord(t,r,"mcp__monkeyai-canvas__canvas_commit_html");pptxComplete(t,r,"committed")
 pptxRecord(t,r,"mcp__monkeyai-canvas__canvas_capture_preview")
 pptxRecord(t,r,"mcp__monkeyai-canvas__design_jury_submit");pptxComplete(t,r,"passed")
 pptxAt(t,r,"prepare-export")
 return r
}
func pptxCheck(t *testing.T,r *WorkflowRuntime) {
 t.Helper()
 if _,err:=r.CompleteStep("声称清单通过","","ready");err==nil{t.Fatal("无执行回执也通过清单")}
 pptxRecord(t,r,pptxPrepare);pptxRecord(t,r,"Bash");pptxComplete(t,r,"ready")
}
func pptxRun(t *testing.T,r *WorkflowRuntime) string {
 t.Helper()
 if _,err:=r.CompleteStep("声称已经导出","","exported");err==nil{t.Fatal("文字替代了真实导出")}
 snapshot:=r.WorkflowStepSnapshot()
 if err:=r.GuardTool(pptxExport);err!=nil{t.Fatal(err)}
 if err:=r.GuardTool(pptxExport);err==nil{t.Fatal("同一步重复导出")}
 if _,err:=r.ObserveToolResultAtStep(snapshot,pptxExport,"{\"exported\":false}");err!=nil{t.Fatal(err)}
 if r.WorkflowStepSnapshot()!=snapshot{t.Fatal("未成功的结果推进了流程")}
 if _,err:=r.ObserveToolResultAtStep(snapshot,pptxExport,"{\"exported\":true,\"validation\":{\"status\":\"unavailable\"}}");err!=nil{t.Fatal(err)}
 return snapshot
}
func TestPptxWorkflowRevisionAndDelivery(t *testing.T) {
 r:=pptxRevision(t);pptxCheck(t,r);pptxAt(t,r,"export")
 pptxRun(t,r);pptxAt(t,r,"verify-export")
 if err:=r.GuardTool(pptxExport);err==nil{t.Fatal("检查阶段重复导出")}
 pptxComplete(t,r,"blocked");pptxAt(t,r,"deliver-with-issues")
 if _,err:=r.CompleteStep("只有路径文字","","completed");err==nil{t.Fatal("无成果登记也能完成")}
 pptxRecord(t,r,pptxPresent);pptxComplete(t,r,"completed")
 if r.Status()!="completed"{t.Fatal(r.Status())}
}
func TestPptxWorkflowRepairCeilingAndLateResults(t *testing.T) {
 r:=pptxRevision(t);pptxCheck(t,r);old:=pptxRun(t,r)
 for _,n:=range []string{"1","2","3"} {
  pptxComplete(t,r,"revise");pptxAt(t,r,"batch-repair-"+n)
  if err:=r.GuardTool(pptxExport);err==nil{t.Fatal("修单页时提前导出")}
  pptxComplete(t,r,"all_fixed");pptxAt(t,r,"prepare-reexport-"+n)
  pptxCheck(t,r);pptxAt(t,r,"reexport-"+n)
  if _,err:=r.ObserveToolResultAtStep(old,pptxExport,"{\"exported\":true}");err!=nil{t.Fatal(err)}
  pptxAt(t,r,"reexport-"+n)
  pptxRun(t,r);pptxAt(t,r,"verify-repair-"+n)
 }
 pptxComplete(t,r,"revise");pptxAt(t,r,"deliver-with-issues")
 if err:=r.GuardTool(pptxExport);err==nil{t.Fatal("第三轮后仍能导出")}
}
func TestPptxWorkflowMissingExportDoesNotFakeDelivery(t *testing.T) {
 r:=pptxRevision(t)
 pptxRecord(t,r,pptxPrepare);pptxRecord(t,r,"Bash")
 if _,err:=r.CompleteStepWithToolAvailability("清单已检查","","ready",func(name string)bool{return name!=pptxExport});err!=nil{t.Fatal(err)}
 pptxAt(t,r,"deliver-blocker")
}
`)
  const overlay = join(temp, 'overlay.json')
  await writeFile(overlay, JSON.stringify({ Replace: { [join(engine, 'internal/skills/monkeyai_pptx_workflow_test.go')]: source } }))
  const result = spawnSync('go', ['test', '-race', '-overlay', overlay, './internal/skills', '-run', '^TestPptxWorkflow', '-count=1', '-v'], {
    cwd: engine, env: { ...process.env, MONKEYAI_PPTX_WORKFLOW: manifest, GOPROXY: 'off', GOTOOLCHAIN: process.env.GOTOOLCHAIN || 'auto' }, encoding: 'utf8', timeout: 120000,
  })
  assert.equal(result.status, 0, [result.error?.message, result.stdout, result.stderr].filter(Boolean).join('\n'))
})
