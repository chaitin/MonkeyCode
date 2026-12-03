export const activityLabels = {
  creating: "正在创建任务…",
  uploading: "正在上传附件…",
  submitting: "正在发送…",
  preparing: "正在准备会话…",
  running: "任务执行中",
  awaitingApproval: "等待你的授权",
  awaitingInput: "等待你的回答",
  configuring: "正在应用设置…",
  compacting: "正在压缩上下文…",
  interrupted: "本轮已中断",
  error: "执行出错",
}

export type SubmissionPhase = "creating" | "uploading" | "submitting"
export type Awaiting = "permission" | "question"

export function composerActivity(state: {
  awaiting?: Awaiting
  dispatch?: { preparing: boolean }
  submission?: SubmissionPhase
  status?: string
  compacting: boolean
  configuring: boolean
}): keyof typeof activityLabels | undefined {
  if (state.awaiting) return state.awaiting === "permission" ? "awaitingApproval" : "awaitingInput"
  if (state.dispatch) return state.dispatch.preparing ? "preparing" : "submitting"
  if (state.submission) return state.submission
  if (state.status === "error" || state.status === "running") return state.status
  if (state.compacting) return "compacting"
  if (state.status === "interrupted") return "interrupted"
  if (state.configuring) return "configuring"
}

export const inputStageLabels = {
  session: "正在启动引擎，并装入技能和规则…",
  skill: "正在等待技能就绪…",
  files: "正在核对附件…",
  resources: "正在装入技能和规则…",
}
export type InputStage = keyof typeof inputStageLabels

export type RunningTask = { id: string; type: "agent" | "process"; subject: string }

export function backgroundActivity(tasks?: RunningTask[], summary?: { agentsRunning?: boolean; processesRunning?: boolean }) {
  const agents = tasks?.filter(task => task.type === "agent").length ?? 0
  const processes = (tasks?.length ?? 0) - agents
  const hasAgents = summary?.agentsRunning ?? !!agents
  const hasProcesses = summary?.processesRunning ?? !!processes
  if (!hasAgents && !hasProcesses) return
  // 摘要先到而清单还没跟上时，只报类型，不显示上一份清单的数量。
  if (!tasks || hasAgents !== !!agents || hasProcesses !== !!processes) return {
    label: hasAgents && hasProcesses ? "后台命令和任务运行中" : hasAgents ? "后台任务运行中" : "后台命令运行中",
  }
  const items = [processes && processes + " 条后台命令", agents && agents + " 个后台任务"].filter(Boolean)
  return { label: items.join("、") + "运行中", tasks }
}
