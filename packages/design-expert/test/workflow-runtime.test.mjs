import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

test('真实工具注册与 AgentLoop 验证专项、查找前置条件、暂停恢复和评审边界', async t => {
  const engine = fileURLToPath(new URL('../../../vendor/ohmyagent/', import.meta.url))
  const skills = fileURLToPath(new URL('../skills/', import.meta.url))
  const temp = await mkdtemp(join(tmpdir(), 'monkeyai-workflow-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const source = join(temp, 'image_test.go')
  await writeFile(source, String.raw`package agent

import (
 "context"
 "encoding/json"
 "fmt"
 "os"
 "path/filepath"
 "strings"
 "testing"
 "github.com/chaitin/ohmyagent/internal/provider"
 "github.com/chaitin/ohmyagent/internal/skills"
 "github.com/chaitin/ohmyagent/internal/tools"
 "github.com/chaitin/ohmyagent/internal/types"
)

const designGenerate = "mcp__monkey_media__media_generate_image"
const designResearch = "mcp__monkey_browser__browser_research"
const designOpen = "mcp__monkey_browser__browser_builtin_open"
const designJury = "mcp__monkey_canvas__design_jury_submit"

type designAliasTool struct { name, policy, content string; fail bool; calls int }
func (x *designAliasTool) Name() string { return x.name }
func (x *designAliasTool) PolicyName() string { return x.policy }
func (x *designAliasTool) Description() string { return "fixture using production aliases" }
func (x *designAliasTool) InputSchema() json.RawMessage { return json.RawMessage("{}") }
func (x *designAliasTool) Execute(context.Context,json.RawMessage,*tools.ToolContext)(*tools.ToolResult,error){
 x.calls++
 return &tools.ToolResult{Content:x.content,IsError:x.fail},nil
}

type designQuestionAsker struct{}
func (designQuestionAsker) AskQuestions(_ context.Context, questions []tools.UserQuestion)([]tools.UserAnswer,error){
 if len(questions)!=1||len(questions[0].Options)!=2{return nil,fmt.Errorf("unexpected control confirmation")}
 return []tools.UserAnswer{{Header:questions[0].Header,Question:questions[0].Question,Selected:[]string{questions[0].Options[0].Label}}},nil
}
type designAnswerProvider struct { calls int; cancel context.CancelFunc }
func (p *designAnswerProvider) ID() string { return "design-answer" }
func (p *designAnswerProvider) ModelID() string { return "design-answer" }
func (p *designAnswerProvider) ContextWindow() int { return 128000 }
func (p *designAnswerProvider) Chat(ctx context.Context,_ provider.ChatParams)(<-chan provider.ChatDelta,error){
 p.calls++
 if p.cancel != nil { p.cancel(); return nil,ctx.Err() }
 c:=make(chan provider.ChatDelta,2)
 c<-provider.ChatDelta{Type:provider.DeltaText,Text:"session-id-test"}
 c<-provider.ChatDelta{Type:provider.DeltaDone}
 close(c)
 return c,nil
}

type designFlow struct {
 loop *AgentLoop
 runtime *skills.WorkflowRuntime
 catalog *skills.Catalog
 registry *tools.ToolRegistry
 mocks map[string]*designAliasTool
 provider *designAnswerProvider
 dir,cwd string
 next int
}
func newDesignFlow(t *testing.T, route, mode string, browser bool) *designFlow {
 t.Helper()
 root:=os.Getenv("MONKEYAI_TEST_SKILLS")
 dirs,err:=os.ReadDir(root);if err!=nil{t.Fatal(err)}
 var entries []skills.Skill
 for _,d:=range dirs{
  if !d.IsDir(){continue}
  path:=filepath.Join(root,d.Name())
  body,err:=os.ReadFile(filepath.Join(path,"SKILL.md"))
  if os.IsNotExist(err){continue};if err!=nil{t.Fatal(err)}
  entries=append(entries,skills.Skill{Name:d.Name(),Directory:path,Description:d.Name(),Body:string(body)})
 }
 entries=append(entries,skills.Skill{Name:"banner-method",Description:"Banner hierarchy",Body:"Original Banner method body"})
 f:=&designFlow{catalog:skills.NewCatalogFromSkills(entries),dir:filepath.Join(t.TempDir(),"skills"),cwd:t.TempDir(),registry:tools.NewToolRegistry(),mocks:map[string]*designAliasTool{},provider:&designAnswerProvider{}}
 f.runtime,err=skills.NewWorkflowRuntime(f.catalog,f.dir);if err!=nil{t.Fatal(err)}
 for _,e:=range []struct{name,policy,body string}{
  {designGenerate,"mcp__monkeyai-media__media_generate_image","{\"source_path\":\"fixture.png\"}"},
  {"mcp__monkey_media__media_get_image_model","mcp__monkeyai-media__media_get_image_model","{\"model\":\"selected-image\",\"image_config\":{\"aspect_ratios\":[\"3:2\",\"2:3\"]}}"},
  {designJury,"mcp__monkeyai-canvas__design_jury_submit","{\"passed\":true}"},
  {"mcp__monkey_canvas__canvas_get_document","mcp__monkeyai-canvas__canvas_get_document","{}"},
  {"mcp__monkey_canvas__canvas_get_selection","mcp__monkeyai-canvas__canvas_get_selection","{}"},
  {"mcp__monkey_canvas__canvas_capture_preview","mcp__monkeyai-canvas__canvas_capture_preview","{}"},
  {"mcp__monkey_canvas__canvas_create_image","mcp__monkeyai-canvas__canvas_create_image","{}"},
  {designResearch,"mcp__monkeyai_browser__browser_research","skill discovery candidates"},
  {designOpen,"mcp__monkeyai_browser__browser_builtin_open","Original external skill body"},
 }{
  if !browser&&(e.name==designResearch||e.name==designOpen){continue}
  x:=&designAliasTool{name:e.name,policy:e.policy,content:e.body};f.mocks[e.name]=x;f.registry.RegisterDynamic(x)
 }
 f.registry.Register(tools.NewAskUserQuestionTool(designQuestionAsker{}))
 f.registry.Register(tools.NewSkillTool(f.catalog,f.runtime))
 f.registry.Register(tools.NewSkillSearchTool(f.catalog))
 f.registry.Register(tools.NewWorkflowTool(f.runtime,f.registry))
 f.loop=NewLoop(LoopOptions{Provider:f.provider,Tools:f.registry,WorkflowGuard:f.runtime,Cwd:f.cwd,MaxTurns:2})
 f.ok(t,"Skill",map[string]any{"skill":"canvas-workflow"})
 f.ok(t,"Workflow",map[string]any{"action":"select_route","route":route})
 f.denied(t,designGenerate,nil)
 f.ok(t,"mcp__monkey_media__media_get_image_model",nil)
 f.denied(t,"mcp__lookalike__media_get_image_model",nil)
 f.complete(t,mode)
 f.denied(t,designGenerate,nil)
 f.complete(t,"ready")
 return f
}
func (f *designFlow) call(name string,args map[string]any)(*tools.ToolResult,error){
 if args==nil{args=map[string]any{}}
 raw,_:=json.Marshal(args);f.next++
 r,err:=f.loop.executeTool(context.Background(),"design-test",types.ToolCall{ID:fmt.Sprint(f.next),Name:name,Input:raw})
 if err==nil&&r!=nil&&r.IsError{err=fmt.Errorf("%s",r.Content)}
 return r,err
}
func (f *designFlow) ok(t *testing.T,name string,args map[string]any)*tools.ToolResult{
 t.Helper();r,err:=f.call(name,args);if err!=nil{t.Fatalf("%s: %v",name,err)};return r
}
func (f *designFlow) denied(t *testing.T,name string,args map[string]any){
 t.Helper();if _,err:=f.call(name,args);err==nil{t.Fatalf("%s unexpectedly allowed",name)}
}
func (f *designFlow) step() string {
 snapshot:=f.runtime.WorkflowStepSnapshot()
 return snapshot[strings.LastIndex(snapshot,":")+1:]
}
func (f *designFlow) control(t *testing.T, action, request string){
 t.Helper()
 f.runtime.SetUserRequest(request,true)
 f.ok(t,"Workflow",map[string]any{"action":action,"evidence":request})
}
func (f *designFlow) complete(t *testing.T,outcome string){
 t.Helper();f.ok(t,"Workflow",map[string]any{"action":"complete_step","outcome":outcome,"evidence":"用户资料已明确主体、交付方式或当前实际结果"})
}
func (f *designFlow) search(t *testing.T){
 t.Helper();f.ok(t,"SkillSearch",map[string]any{"query":"no-such-banner-method"})
}
func newDesignExtractionFlow(t *testing.T) *designFlow {
 t.Helper()
 f:=newDesignFlow(t,"image","flat",true)
 f.control(t,"cancel","取消图片创作，改为只提取参考图风格")
 f.ok(t,"Skill",map[string]any{"skill":"canvas-workflow"})
 f.ok(t,"Workflow",map[string]any{"action":"select_route","route":"extract-image-style"})
 for _,name:=range []string{"Read","Write","Bash"} {
  x:=&designAliasTool{name:name,policy:name,content:"style_template_ok"}
  f.mocks[name]=x
  f.registry.RegisterDynamic(x)
 }
 return f
}
func TestDesignStyleExtractionIsolation(t *testing.T){
 f:=newDesignExtractionFlow(t)
 if !strings.Contains(f.runtime.Guidance(),"# Skill: reference-image-style\n"){t.Fatal("missing extraction method")}
 f.denied(t,designGenerate,nil)
 f.denied(t,"mcp__monkey_canvas__canvas_create_image",nil)
 f.denied(t,"mcp__monkey_media__media_get_image_model",nil)
 f.denied(t,"Write",map[string]any{"file_path":filepath.Join(f.cwd,"image-styles","test.json")})
 f.denied(t,"Workflow",map[string]any{"action":"complete_step","outcome":"ready","evidence":"声称看过图不能替代读取"})
 f.complete(t,"source_unreadable")
 if f.step()!="inspect-source"{t.Fatal("unreadable source advanced")}
 f.ok(t,"Read",map[string]any{"file_path":filepath.Join(f.cwd,"reference.png")})
 f.complete(t,"ready")
 f.denied(t,designGenerate,nil)
 f.denied(t,"mcp__monkey_canvas__canvas_create_image",nil)
 f.denied(t,"Bash",map[string]any{"command":"node unsafe.js"})
 f.denied(t,"Write",map[string]any{"file_path":filepath.Join(f.cwd,"outside.json")})
 f.denied(t,"Write",map[string]any{"file_path":filepath.Join(f.cwd,"..","outside.json")})
 f.denied(t,"Workflow",map[string]any{"action":"complete_step","outcome":"ready","evidence":"没有保存文件"})
 f.ok(t,"Write",map[string]any{"file_path":filepath.Join(f.cwd,"image-styles","test.json"),"content":"{}"})
 f.complete(t,"ready")
 f.denied(t,"Write",map[string]any{"file_path":filepath.Join(f.cwd,"image-styles","test.json")})
 f.denied(t,"Workflow",map[string]any{"action":"complete_step","outcome":"passed","evidence":"没有运行校验"})
 f.ok(t,"Bash",map[string]any{"command":"node check_template.mjs image-styles/test.json"})
 f.complete(t,"failed")
 if f.step()!="build-template"{t.Fatal("failed validation did not return to template")}
 f.ok(t,"Write",map[string]any{"file_path":filepath.Join(f.cwd,"image-styles","test.json"),"content":"{}"})
 f.complete(t,"ready")
 f.ok(t,"Bash",map[string]any{"command":"node check_template.mjs image-styles/test.json"})
 f.complete(t,"passed")
 f.denied(t,designGenerate,nil)
 f.denied(t,"mcp__monkey_canvas__canvas_create_image",nil)
 f.complete(t,"completed")
 if err:=f.runtime.GuardComplete();err!=nil{t.Fatal(err)}
 if f.mocks[designGenerate].calls!=0{t.Fatal("extraction incurred generation")}
}
func TestDesignStyleMethodsComposeWithoutRootSwitch(t *testing.T){
 for _,route:=range []string{"poster","greeting-card","image"}{
  for _,reference:=range []bool{false,true}{
   t.Run(fmt.Sprintf("%s/reference=%v",route,reference),func(t *testing.T){
    f:=newDesignFlow(t,route,"ready",true)
    if reference { f.ok(t,"Skill",map[string]any{"skill":"reference-image-style"}) }
    f.ok(t,"Skill",map[string]any{"skill":"image-style-generation"})
    if f.step()!="create-artifact"{t.Fatal("method changed root flow")}
    f.ok(t,designGenerate,nil)
    f.denied(t,designGenerate,nil)
    f.complete(t,"committed")
    f.ok(t,designJury,nil)
    if f.step()!="next-image"{t.Fatal("style generation skipped review")}
   })
  }
 }
}
func TestDesignLogoStyleTemplateUsesDirectPlan(t *testing.T){
 f:=newDesignFlow(t,"image","flat",true)
 f.control(t,"cancel","取消旧创作，改为用已有风格模板做 Logo")
 f.ok(t,"Skill",map[string]any{"skill":"canvas-workflow"})
 f.ok(t,"Workflow",map[string]any{"action":"select_route","route":"logo"})
 f.complete(t,"ready")
 f.complete(t,"no_reference")
 f.complete(t,"user_direction")
 if f.step()!="plan-user-direction"{t.Fatal("template did not reach direct logo plan")}
 f.ok(t,"Skill",map[string]any{"skill":"image-style-generation"})
 if f.step()!="plan-user-direction"{t.Fatal("logo method changed route")}
 f.complete(t,"ready")
 if f.step()!="create-final-artifact"{t.Fatal("logo entered template search")}
}
func TestDesignSpecialistLoading(t *testing.T){
 for _,e:=range []struct{route,skill string}{{"poster","poster-design"},{"greeting-card","greeting-card-design"},{"image","image-design"}}{
  t.Run(e.route,func(t *testing.T){
   f:=newDesignFlow(t,e.route,"flat",true)
   guidance:=f.runtime.Guidance()
   for _,skill:=range []string{"poster-design","greeting-card-design","image-design","logo-design"}{
    loaded:=strings.Contains(guidance,"# Skill: "+skill+"\n")
    if loaded!=(skill==e.skill){t.Fatalf("unexpected skill %s in %s",skill,e.route)}
   }
   if !strings.Contains(guidance,"# Skill: image-production\n"){t.Fatal("missing shared production protocol")}
   f.ok(t,designGenerate,nil)
   f.denied(t,"mcp__monkeyai-media__media_generate_image",nil)
   if f.mocks[designGenerate].calls!=1{t.Fatal("paid call escaped canonical quota")}
  })
 }
}
func TestDesignMissingMethodCannotSkipWeb(t *testing.T){
 f:=newDesignFlow(t,"image","ready",true)
 f.denied(t,designGenerate,nil)
 f.denied(t,"Workflow",map[string]any{"action":"complete_step","outcome":"committed","evidence":"我已经查过"})
 f.denied(t,"Workflow",map[string]any{"action":"complete_step","outcome":"method_unavailable","evidence":"我没找到"})
 f.ok(t,"Skill",map[string]any{"skill":"image-design"})
 f.denied(t,designGenerate,nil)
 f.denied(t,"Skill",map[string]any{"skill":"not-installed"})
 f.denied(t,designGenerate,nil)
 f.ok(t,designResearch,map[string]any{"queries":[]string{"product facts"}})
 f.search(t)
 f.ok(t,"Skill",map[string]any{"skill":"html-design"})
 f.denied(t,designGenerate,nil)
 f.denied(t,"Workflow",map[string]any{"action":"complete_step","outcome":"method_unavailable","evidence":"此前查过产品"})
 f.ok(t,designResearch,map[string]any{"queries":[]string{"Banner design skill SKILL.md"}})
 f.denied(t,designGenerate,nil)
 f.ok(t,designOpen,map[string]any{"url":"https://example.com/SKILL.md"})
 f.ok(t,designGenerate,nil)
 if f.mocks[designGenerate].calls!=1{t.Fatal("unexpected generation")}
}
func TestDesignLocalMethodAndFailureFallback(t *testing.T){
 t.Run("actual-local-body",func(t *testing.T){
  f:=newDesignFlow(t,"image","ready",true)
  f.ok(t,"SkillSearch",map[string]any{"query":"banner"})
  f.denied(t,designGenerate,nil)
  r:=f.ok(t,"Skill",map[string]any{"skill":"banner-method"})
  if !strings.Contains(r.Content,"Original Banner method body"){t.Fatal("method not read")}
  f.ok(t,designGenerate,nil)
 })
 for _,mode:=range []string{"missing","failed","offline","browser-unavailable"}{
  t.Run(mode,func(t *testing.T){
   outcome:="ready";if mode=="offline"{outcome="offline"}
   f:=newDesignFlow(t,"image",outcome,mode!="browser-unavailable")
   f.search(t)
   if mode=="failed"{f.mocks[designResearch].fail=true;f.denied(t,designResearch,nil)}
   if mode=="missing"{f.ok(t,designResearch,map[string]any{"queries":[]string{"Banner SKILL.md"}})}
   f.complete(t,"method_unavailable")
   f.ok(t,designGenerate,nil)
   f.complete(t,"method_unavailable")
   f.denied(t,designGenerate,nil)
   if f.mocks[designGenerate].calls!=1{t.Fatal("self-transition reset quota")}
  })
 }
}
func TestDesignReviewAndCancellation(t *testing.T){
 for _,pass:=range []bool{true,false}{
  t.Run(fmt.Sprint(pass),func(t *testing.T){
   f:=newDesignFlow(t,"poster","flat",true)
   for round:=1;round<=3;round++{
    f.denied(t,designJury,nil)
    f.ok(t,designGenerate,nil)
    f.complete(t,"committed")
    f.denied(t,designGenerate,nil)
    f.denied(t,"Workflow",map[string]any{"action":"complete_step","outcome":"passed","evidence":"passed"})
    f.mocks[designJury].content=fmt.Sprintf("{\"passed\":%v}",pass)
    f.ok(t,designJury,nil)
    if pass||round==3{break}
   }
   if f.step()!="next-image"{t.Fatal("review did not stop",f.runtime.Guidance())}
   f.denied(t,designJury,nil);f.denied(t,designGenerate,nil)
   f.complete(t,"complete");f.complete(t,"completed")
   if err:=f.runtime.GuardComplete();err!=nil{t.Fatal(err)}
  })
 }
 f:=newDesignFlow(t,"greeting-card","flat",true)
 f.complete(t,"cancelled")
 f.denied(t,designGenerate,nil)
 g:=newDesignFlow(t,"image","flat",true)
 g.control(t,"cancel","退出旧流程，改为只快速生图")
 g.ok(t,"Skill",map[string]any{"skill":"image-generation"})
 g.ok(t,designGenerate,nil)
}
func TestDesignOfflineFlatDoesNotRequireMethodDiscovery(t *testing.T){
 for _,route:=range []string{"image","poster","greeting-card"}{
  for _,browser:=range []bool{false,true}{
   t.Run(fmt.Sprintf("%s/browser=%v",route,browser),func(t *testing.T){
    f:=newDesignFlow(t,route,"flat_offline",browser)
    f.ok(t,designGenerate,nil)
    f.denied(t,"mcp__monkeyai-media__media_generate_image",nil)
    for _,name:=range []string{designResearch,designOpen}{
     if x:=f.mocks[name];x!=nil&&x.calls!=0{t.Fatalf("offline task called %s",name)}
    }
    f.complete(t,"committed")
    f.ok(t,designJury,nil)
    if f.step()!="next-image"{t.Fatal("offline flat task did not finish review")}
   })
  }
 }
}

func TestDesignPauseQuestionAndResume(t *testing.T){
 f:=newDesignFlow(t,"image","flat",true)
 f.ok(t,designGenerate,nil)
 ctx,cancel:=context.WithCancel(context.Background());defer cancel()
 f.provider.cancel=cancel
 result,err:=f.loop.Run(ctx,"开始制作")
 if err==nil||result==nil||result.StopReason!=StopInterrupted||f.runtime.Status()!="paused"{t.Fatalf("not paused: result=%+v err=%v state=%s",result,err,f.runtime.Status())}
 restored,err:=skills.NewWorkflowRuntime(f.catalog,f.dir);if err!=nil{t.Fatal(err)}
 if restored.Status()!="paused"{t.Fatal("pause not durable")}
 f.runtime=restored
 f.registry.Register(tools.NewWorkflowTool(restored,f.registry))
 f.registry.Register(tools.NewSkillTool(f.catalog,restored))
 f.loop=NewLoop(LoopOptions{Provider:f.provider,Tools:f.registry,WorkflowGuard:restored,Cwd:f.cwd,MaxTurns:2})
 f.provider.cancel=nil;f.provider.calls=0
 result,err=f.loop.Run(context.Background(),"只告诉我当前会话 ID")
 if err!=nil||result.StopReason!=StopComplete||f.provider.calls!=1||f.runtime.Status()!="paused"{t.Fatalf("question resumed workflow: %+v err=%v calls=%d",result,err,f.provider.calls)}
 f.denied(t,designGenerate,nil)
 f.denied(t,"Workflow",map[string]any{"action":"resume"})
 f.control(t,"resume","继续刚才的设计")
 f.denied(t,designGenerate,nil)
 if f.mocks[designGenerate].calls!=1{t.Fatal("resume regenerated existing paid image")}
 f.complete(t,"committed")
 f.ok(t,designJury,nil)
}
`)
  const overlay = join(temp, 'overlay.json')
  await writeFile(overlay, JSON.stringify({ Replace: {
    [join(engine, 'internal/agent/monkeyai_design_regression_test.go')]: source,
  } }))
  const result = spawnSync('go', [
    'test', '-race', '-overlay', overlay, './internal/agent', '-run', '^TestDesign', '-count=1', '-v',
  ], { cwd: engine, env: { ...process.env, MONKEYAI_TEST_SKILLS: skills }, encoding: 'utf8', timeout: 120_000 })
  assert.equal(result.status, 0, [result.error?.message, result.stdout, result.stderr].filter(Boolean).join('\n'))
})
