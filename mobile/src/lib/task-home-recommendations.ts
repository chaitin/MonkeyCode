/**
 * [INPUT]: 无外部依赖，纯内置静态数据。
 * [OUTPUT]: HomeRecommendation 类型、200 条推荐文案 HOME_RECOMMENDATIONS，
 *           chooseHomeRecommendations() 按封面类别各抽一条并打乱顺序，
 *           LAUNCH_RECOMMENDATIONS 为本次启动的首屏批次。
 * [POS]: 新对话首页「试试这些？」的文案池，与问候语、近期任务分开放，
 *        新增或调整推荐只改这里，不动首页组件。
 * [PROTOCOL]: 每条推荐必须自带全部参数（对象、预算、时长、偏好等），
 *             用户点开即可得到完整结果；用平实的请求语气，
 *             不写「直接」「不用再问我」这类强调一次性的提示词。
 */

export interface HomeRecommendation {
  id: string;
  title: string;
  category: string;
  cover: 'report' | 'travel' | 'data';
  /** 自带全部参数、一次交付的完整任务；不能要求用户再补充信息。 */
  prompt: string;
}

export const HOME_RECOMMENDATIONS: readonly HomeRecommendation[] = [
  {
    id: 'weekly-report',
    title: '每周复用的周报模板',
    category: '写作',
    cover: 'report',
    prompt:
      '给我一份每周复用的周报模板：产品经理向直属上级汇报，含进展、数据、风险和下周计划四项，每项配一句填写示例，全文不超过 400 字，末尾附三条提升可读性的建议。',
  },
  {
    id: 'monthly-review',
    title: '月度总结怎么写',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我写一份月度工作总结：运营岗位，本月主要做了三场活动和一个新渠道测试，按成果、数据、问题、下月计划四段组织，每段 150 字左右，避免堆形容词。',
  },
  {
    id: 'okr-draft',
    title: '季度 OKR 草案',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我起草一份团队季度 OKR：5 人研发小组，目标是提升下单链路稳定性与迭代速度，给出 2 个目标，每个目标 3 个可量化关键结果，写清度量口径与基线值。',
  },
  {
    id: 'meeting-notes',
    title: '会议纪要模板',
    category: '办公',
    cover: 'report',
    prompt:
      '给我一份会议纪要模板：适用于 6 到 10 人的周会，包含议题、结论、待办、负责人、截止时间五栏，待办用表格呈现，另附一段 60 字内的会议摘要写法。',
  },
  {
    id: 'meeting-followup',
    title: '会后跟进邮件',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我写一封会后跟进邮件：主题是确定下季度投放预算，参会人有市场、财务和我的上级，邮件列出三条结论和四项待办，附负责人与时间，语气简洁不客套。',
  },
  {
    id: 'resignation-letter',
    title: '辞职信怎么写',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我写一封辞职信：工作三年，因个人发展申请离职，提前一个月提出，感谢团队并承诺做好交接，全文 200 字内，语气真诚克制，不提负面评价。',
  },
  {
    id: 'leave-email',
    title: '年假申请邮件',
    category: '邮件',
    cover: 'report',
    prompt:
      '帮我写一封年假申请邮件：申请下周三到周五共 3 天年假，手上两个项目在推进，交接给同组的李工，语气正式简洁，给出标题和 200 字内正文，另附一段交接说明。',
  },
  {
    id: 'raise-request',
    title: '涨薪沟通稿',
    category: '沟通',
    cover: 'report',
    prompt:
      '帮我准备一份涨薪沟通稿：入职两年，负责的项目带来约 20% 的效率提升，希望涨幅 15%，按现状、贡献、诉求、备选方案四段写成一分钟口述稿，语气专业不卑不亢。',
  },
  {
    id: 'apology-email',
    title: '项目事故道歉邮件',
    category: '沟通',
    cover: 'report',
    prompt:
      '帮我写一封事故道歉邮件：昨天线上接口故障 40 分钟，影响部分用户下单，已回滚并定位原因，邮件说明影响范围、处理过程、后续改进三条，语气负责不推诿。',
  },
  {
    id: 'complaint-reply',
    title: '客诉回复模板',
    category: '沟通',
    cover: 'report',
    prompt:
      '给我一套客诉回复模板：电商场景，覆盖物流延迟、商品破损、退款未到账三类，每类给一句共情开场、事实说明和补偿口径，承诺时限写清楚，不夸大赔偿。',
  },
  {
    id: 'delay-notice',
    title: '项目延期通知',
    category: '沟通',
    cover: 'report',
    prompt:
      '帮我写一封项目延期通知：原定本周五上线的功能因联调问题推迟到下周三，邮件写清延期原因、影响范围、新的时间点和请求配合事项，语气坦诚不找借口。',
  },
  {
    id: 'dunning-email',
    title: '催款邮件怎么写',
    category: '沟通',
    cover: 'report',
    prompt:
      '帮我写一封催款邮件：对方公司逾期 15 天未付 8 万元服务费，先陈述事实与合同条款，再给出付款期限和联系人，语气坚定但保留合作空间，不写威胁性表述。',
  },
  {
    id: 'welcome-email',
    title: '新人入职欢迎信',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我写一封新人入职欢迎邮件：对方是三年经验的后端工程师，下周一到岗，邮件包含欢迎语、第一天安排、需要准备的材料和三位对接人，控制在 250 字内。',
  },
  {
    id: 'farewell-email',
    title: '离职告别邮件',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我写一封离职告别邮件：在团队工作三年，下周五离职，感谢两位带过我的同事，附上私人邮箱方便后续联系，全文 200 字内，语气真诚不煽情。',
  },
  {
    id: 'cold-email',
    title: '商务初次联系邮件',
    category: '沟通',
    cover: 'report',
    prompt:
      '帮我写一封商务初次联系邮件：我们是一家做企业培训的公司，对方是 500 人规模制造企业的人力负责人，邮件说明来意和能解决的一个具体问题，控制在 180 字内。',
  },
  {
    id: 'partnership-followup',
    title: '合作跟进邮件',
    category: '沟通',
    cover: 'report',
    prompt:
      '帮我写一封合作跟进邮件：上次沟通后对方表示要考虑，现在过去两周，邮件回顾一个共识、补充一份报价区间，并给出下一步建议，语气礼貌不催促。',
  },
  {
    id: 'reject-cooperation',
    title: '婉拒合作邮件',
    category: '沟通',
    cover: 'report',
    prompt:
      '帮我写一封婉拒合作的邮件：对方提出的渠道合作与我们的方向不符，邮件先肯定对方价值，再说明当前阶段的取舍，最后保留未来联系的可能，全文 150 字内。',
  },
  {
    id: 'meeting-invite',
    title: '会议邀请邮件',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我写一封会议邀请邮件：议题是年度预算复盘，时间下周二下午三点，时长 90 分钟，需要财务和三位业务负责人参加，邮件写清议程、会前准备材料和预期产出。',
  },
  {
    id: 'company-announce',
    title: '全员公告怎么写',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我写一份全员公告：公司从下月起把弹性上班时间调整为 9 点到 10 点半之间打卡，说明调整原因、执行时间、考勤口径和咨询渠道，不超过 300 字。',
  },
  {
    id: 'policy-change',
    title: '制度变更通知',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我写一份报销制度变更通知：差旅住宿标准按城市分级调整，说明变更内容、生效日期、过渡期处理方式和常见问题，用「原标准—新标准」对照表呈现。',
  },
  {
    id: 'self-intro-en',
    title: '一分钟英文自我介绍',
    category: '面试',
    cover: 'report',
    prompt:
      '帮我写一份一分钟英文自我介绍：三年经验后端开发，主要用 Go 和 PostgreSQL，面一家跨境电商的海外团队，给出英文正文、中文对照和发音提示，控制在 130 词。',
  },
  {
    id: 'interview-intro',
    title: '面试自我介绍',
    category: '面试',
    cover: 'report',
    prompt:
      '帮我写一份面试自我介绍：五年经验的产品经理，做过两个从零到一的企业端产品，按一句话定位、两段项目、一个能力总结的结构写成 90 秒口述稿。',
  },
  {
    id: 'interview-questions',
    title: '面试问题清单',
    category: '面试',
    cover: 'report',
    prompt:
      '帮我列一份面试问题清单：应聘数据分析师岗位，覆盖 SQL、业务分析、统计基础和项目追问四类，每类 5 个问题，并给每个问题标注面试官想听什么。',
  },
  {
    id: 'resume-bullets',
    title: '简历项目描述',
    category: '求职',
    cover: 'report',
    prompt:
      '帮我把一段工作经历改写成简历要点：负责会员体系，做了积分改版和复购召回，按「背景—动作—结果」写成 3 条，每条不超过 40 字，结果尽量量化。',
  },
  {
    id: 'resume-tailor',
    title: '简历按 JD 调整',
    category: '求职',
    cover: 'report',
    prompt:
      '帮我按岗位描述调整简历：目标岗位是 SaaS 客户成功经理，我把岗位要求和简历内容发你，标出哪些经历要提前、哪些可删、哪些需要补一条量化结果。',
  },
  {
    id: 'cover-letter',
    title: '求职信怎么写',
    category: '求职',
    cover: 'report',
    prompt:
      '帮我写一封求职信：应聘一家新能源公司的项目经理，我有三年硬件项目管理经验，信里说明匹配的三点、为什么选这家公司，控制在 300 字内，不重复简历原文。',
  },
  {
    id: 'promotion-defense',
    title: '晋升答辩稿',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我写一份晋升答辩稿：从高级工程师晋升技术专家，材料包括两个核心项目和技术影响力，按背景、难点、我的决策、结果、沉淀五段写成五分钟讲稿，配三页要点。',
  },
  {
    id: 'performance-review',
    title: '绩效自评怎么写',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我写一份绩效自评：本季度完成三个项目和一次架构优化，按目标达成、超出预期、待改进三部分写，每部分给两条证据，避免空泛形容词，总长 500 字。',
  },
  {
    id: 'exit-interview',
    title: '离职面谈提纲',
    category: '办公',
    cover: 'report',
    prompt:
      '给我一份离职面谈提纲：员工主动提出离职，面谈 30 分钟，覆盖离职原因、团队协作、管理建议、可挽留空间四块，每块给 3 个开放式问题。',
  },
  {
    id: 'wedding-speech',
    title: '三分钟的婚礼致辞',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我写一份三分钟的婚礼致辞：新郎认识十年的发小，风格幽默但不冒犯，不讲低俗段子，结尾落在祝福，给出完整讲稿、停顿提示和一个可现场调整的简版。',
  },
  {
    id: 'annual-toast',
    title: '年会祝酒词',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我写一段年会祝酒词：公司 80 人，今年业绩增长 30%，上台讲两分钟，包含感谢、回顾一个具体瞬间、明年一句话期待，最后带一句祝酒，语气轻松不油腻。',
  },
  {
    id: 'award-speech',
    title: '获奖感言',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我写一段获奖感言：团队拿到年度最佳项目奖，我代表 6 人小组上台讲 90 秒，感谢两位关键协作方，提一个具体困难时刻，结尾把功劳给团队。',
  },
  {
    id: 'graduation-speech',
    title: '毕业典礼致辞',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我写一段毕业致辞：作为毕业生代表在学院典礼上讲三分钟，主题是不确定里怎么选，用一个自己转专业的经历开头，结尾给同学一句实在的建议。',
  },
  {
    id: 'birthday-wish',
    title: '生日祝福文案',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我写五条生日祝福：分别给同事、闺蜜、母亲、上级、孩子，每条 60 字内，风格各不相同，避免「生日快乐、万事如意」这类套话。',
  },
  {
    id: 'memorial-speech',
    title: '追思会悼词',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我写一段追思会悼词：悼念一位 78 岁的长辈，讲三分钟，包含两件具体的往事和一份对家人的影响，语气克制庄重，不涉及宗教内容。',
  },
  {
    id: 'product-intro',
    title: '产品介绍文案',
    category: '营销',
    cover: 'report',
    prompt:
      '帮我写一份产品介绍文案：一款面向中小企业的报销工具，解决贴票和审批慢的问题，按一句话价值、三个场景、一段价格说明的结构写，300 字内，不用绝对化用语。',
  },
  {
    id: 'release-note',
    title: '新功能发布文案',
    category: '营销',
    cover: 'report',
    prompt:
      '帮我写一段新功能发布文案：产品上线了批量导入功能，支持 Excel 和 CSV，按「解决了什么麻烦—怎么用—注意事项」三段写，250 字内，附一条应用内推送短文案。',
  },
  {
    id: 'changelog-polish',
    title: '更新日志改写',
    category: '营销',
    cover: 'report',
    prompt:
      '帮我改写一段更新日志：原文是「优化若干问题、修复若干缺陷」这类表述，改成用户能看懂的三条改动，每条说明影响范围，不夸大也不隐瞒。',
  },
  {
    id: 'store-copy',
    title: '应用商店文案',
    category: '营销',
    cover: 'report',
    prompt:
      '帮我写一份应用商店文案：一款远程任务协作工具，受众是经常出差的职场人，给出标题 30 字、副标题 60 字、五条卖点和一段 300 字描述，不用绝对化用语。',
  },
  {
    id: 'landing-copy',
    title: '落地页文案',
    category: '营销',
    cover: 'report',
    prompt:
      '帮我写一份落地页文案：一款面向自由职业者的记账工具，按主标题、副标题、三个功能块、一个常见疑问、一个行动按钮组织，语气具体，不堆形容词。',
  },
  {
    id: 'slogan',
    title: '一句话 slogan',
    category: '营销',
    cover: 'report',
    prompt:
      '帮我起 10 个品牌 slogan：产品是做远程开发环境同步的工具，面向中小技术团队，每条不超过 12 字，要具体可感知，不出现「赋能」「引领」这类词。',
  },
  {
    id: 'wechat-post',
    title: '公众号推文',
    category: '新媒体',
    cover: 'report',
    prompt:
      '帮我写一篇公众号推文：主题是远程办公三年踩过的五个沟通坑，1200 字左右，用第一人称，每段一个小标题，结尾给三条可执行建议，不写鸡汤。',
  },
  {
    id: 'xiaohongshu-note',
    title: '小红书笔记',
    category: '新媒体',
    cover: 'report',
    prompt:
      '帮我写一篇小红书笔记：主题是通勤包里必带的六件东西，标题 20 字内带情绪，正文分点写用途和价格区间，末尾加三个相关话题标签，语气像朋友分享。',
  },
  {
    id: 'weibo-post',
    title: '微博文案三条',
    category: '新媒体',
    cover: 'report',
    prompt:
      '帮我写三条微博文案：分别是产品上新、行业观察、团队日常，每条 140 字内，第一条带一个具体数字，第二条给一个反常识观点，第三条用口语。',
  },
  {
    id: 'short-video-script',
    title: '短视频脚本',
    category: '新媒体',
    cover: 'report',
    prompt:
      '帮我写一个 60 秒短视频脚本：讲怎么用手机拍出清楚的证件照，分镜用表格给出画面、口播、字幕，开头 3 秒要有钩子，结尾一句行动号召。',
  },
  {
    id: 'podcast-outline',
    title: '播客提纲',
    category: '新媒体',
    cover: 'report',
    prompt:
      '帮我做一份 40 分钟播客提纲：主题是程序员的第二职业，分三个段落，每段给出开场问题、三个追问和一个小结，最后留一个下期预告钩子。',
  },
  {
    id: 'newsletter',
    title: '邮件简报模板',
    category: '新媒体',
    cover: 'report',
    prompt:
      '帮我设计一份月度邮件简报模板：面向订阅用户，包含本期要点三条、一个深度链接、一个读者问答、一句结尾问候，控制在一屏内，主题行给三个备选。',
  },
  {
    id: 'blog-outline',
    title: '技术博客提纲',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我列一篇技术博客的提纲：主题是把一个慢接口从 2 秒优化到 200 毫秒，按背景、定位过程、三个优化手段、数据对比、可复用清单组织，每个小节点明要放的图表。',
  },
  {
    id: 'prd-framework',
    title: '需求文档框架',
    category: '产品',
    cover: 'report',
    prompt:
      '给我一份需求文档框架：适用于中等规模的企业端功能，包含背景与目标、用户与场景、功能说明、边界与不做的事、数据口径、验收标准六部分，每部分标注必须写清的点。',
  },
  {
    id: 'user-story',
    title: '用户故事拆解',
    category: '产品',
    cover: 'report',
    prompt:
      '帮我把一个需求拆成用户故事：需求是让管理员能批量调整成员权限，按角色和权限维度拆成 5 条故事，每条写清触发条件、操作、结果和验收口径。',
  },
  {
    id: 'incident-review',
    title: '故障复盘报告',
    category: '技术',
    cover: 'report',
    prompt:
      '帮我写一份故障复盘：昨天数据库连接池耗尽导致服务不可用 25 分钟，按时间线、影响面、表层原因、根本原因、改进项五段写，改进项要带负责人和截止时间。',
  },
  {
    id: 'action-items',
    title: '复盘行动项',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我把一次项目复盘的结论整理成行动项：共 8 条讨论内容，归类成流程、工具、沟通三类，每条给出动作、负责人、截止时间和验收方式，用表格呈现。',
  },
  {
    id: 'competitor-brief',
    title: '竞品对比摘要',
    category: '产品',
    cover: 'report',
    prompt:
      '帮我做一份竞品对比摘要：三家同类产品的定价、核心功能、目标客户、明显短板四列对比，最后一页给三条我们能做的差异化选择，注明信息截止时间。',
  },
  {
    id: 'research-plan',
    title: '用户调研计划',
    category: '产品',
    cover: 'report',
    prompt:
      '帮我写一份用户调研计划：目标是搞清楚新用户首周流失的原因，样本 12 人，包含招募标准、访谈脚本框架、时间安排和分析方法，控制在两页内。',
  },
  {
    id: 'interview-guide',
    title: '用户访谈提纲',
    category: '产品',
    cover: 'report',
    prompt:
      '给我一份用户访谈提纲：对象是使用过三次以上的老用户，25 分钟，按使用场景、最烦的一步、如果去掉一个功能会选哪个组织问题，每个问题后给追问示例。',
  },
  {
    id: 'survey-design',
    title: '问卷设计',
    category: '产品',
    cover: 'report',
    prompt:
      '帮我设计一份问卷：调查团队内部工具满意度，10 道题以内，包含单选题、量表题和一道开放题，避免引导性表述，末尾说明预计填写时长和数据用途。',
  },
  {
    id: 'training-outline',
    title: '新人培训大纲',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我做一份新人培训大纲：技术团队新人第一个月，分环境搭建、代码规范、业务理解、独立交付四阶段，每阶段给出学习材料、练习任务和验收人。',
  },
  {
    id: 'course-notes',
    title: '课程笔记整理',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我把课程笔记整理成结构化文档：内容是一堂 90 分钟的项目管理课，按概念、方法、案例、我的疑问四部分归类，保留原始例子，删掉口头重复内容。',
  },
  {
    id: 'reading-notes',
    title: '读书笔记模板',
    category: '写作',
    cover: 'report',
    prompt:
      '给我一份读书笔记模板：包含一句话总结、三个核心观点、两个可马上用的方法、一段个人反驳，每部分给一行填写示例，适合非虚构类书籍。',
  },
  {
    id: 'book-summary',
    title: '一本书的三页摘要',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我写一份三页摘要：书是《人月神话》，面向没读过的技术管理者，按核心命题、三个关键论点、对今天还成立与已过时的部分组织，标注页码方便核对。',
  },
  {
    id: 'bilingual-polish',
    title: '中英润色',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我润色一段中英双语介绍：内容是一段公司介绍，中文 200 字、英文 120 词，要求术语统一、语气专业、去掉机翻痕迹，给出修改后版本和三条主要改动说明。',
  },
  {
    id: 'tone-rewrite',
    title: '一句话改成三种语气',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我把一段话改成三种语气：原文是一封拒绝对方加需求的回复，分别给出正式、委婉、直白三个版本，每版 100 字内，保留事实和边界。',
  },
  {
    id: 'shorten-text',
    title: '压缩到 200 字',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我把一段 800 字的项目说明压缩到 200 字：保留目标、范围、时间、风险和需要决策的事项，删掉背景铺垫，给出压缩后的版本和三处被删内容的说明。',
  },
  {
    id: 'outline-expand',
    title: '提纲扩写成文',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我把一份提纲扩写成文章：主题是团队如何做技术选型，提纲有五点，扩成 1200 字，每点配一个具体场景例子，结尾给三条判断标准，不堆砌术语。',
  },
  {
    id: 'fact-check',
    title: '事实核查清单',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我列一份事实核查清单：给一篇即将发布的行业文章用，覆盖数据来源、时间表述、引用原话、绝对化用语四类，每类给出三个要问自己的问题。',
  },
  {
    id: 'contract-points',
    title: '合同要点摘录',
    category: '法务',
    cover: 'report',
    prompt:
      '帮我摘一份合同的要点：这是一份软件外包服务合同，按付款节点、交付物、验收标准、违约责任、终止条件五块列出关键条款，标出需要我重点核对的三处。',
  },
  {
    id: 'faq-draft',
    title: 'FAQ 整理',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我整理一份 FAQ：产品最近上线了新的计费方式，把客服收到的 20 个问题归类成 6 条常见问题，每条给一句回答和一条延伸说明，语气直白。',
  },
  {
    id: 'sop-writer',
    title: '操作手册 SOP',
    category: '办公',
    cover: 'report',
    prompt:
      '帮我写一份 SOP：内容是每月初的账单核对流程，按准备、执行、复核、归档四步写，每步列出操作动作、负责人和常见错误，最后给一张检查清单。',
  },
  {
    id: 'dali-trip',
    title: '大理三天两晚怎么玩',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我安排大理三天两晚的行程：两个人从昆明出发，人均预算 2500 元，4 月出行，节奏慢，偏爱自然风景和本地菜，按天列出交通、住宿区域、餐饮和景点，标出需提前预订的项目。',
  },
  {
    id: 'qinggan-loop',
    title: '青甘大环线七天自驾',
    category: '自驾',
    cover: 'travel',
    prompt:
      '帮我做一份青甘大环线七天自驾方案：两个人从西宁出发，租一台 SUV，总预算 12000 元，9 月出行，覆盖青海湖、茶卡、张掖和敦煌，按天给出路线、里程、落脚城镇和大致花费。',
  },
  {
    id: 'chuanxi-loop',
    title: '川西小环线四天',
    category: '自驾',
    cover: 'travel',
    prompt:
      '帮我排一份川西小环线四天路线：从成都出发，两个人，一辆城市 SUV，预算 5000 元，10 月出行，走四姑娘山到丹巴一带，标出海拔较高路段和需提前订的住宿。',
  },
  {
    id: 'xinjiang-trip',
    title: '新疆八天怎么走',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我规划新疆八天行程：乌鲁木齐进出，两个人，预算 16000 元，7 月出行，想看草原和雪山，节奏不赶，按天给出交通方式、落脚点和每日车程，标注长距离路段。',
  },
  {
    id: 'duku-highway',
    title: '独库公路自驾注意',
    category: '自驾',
    cover: 'travel',
    prompt:
      '帮我做一份独库公路自驾方案：两个人，从独山子到库车，计划两天走完，7 月出行，说明开放时间、加油点、限速和天气备选，附一份车辆检查清单。',
  },
  {
    id: 'sanya-family',
    title: '三亚亲子五天',
    category: '家庭',
    cover: 'travel',
    prompt:
      '帮我安排三亚亲子五天四晚：两大一小，孩子 4 岁，预算 15000 元，1 月出行，希望每天有午休时间，按天给出住宿区域、玩水和室内备选，标出要提前订的票。',
  },
  {
    id: 'xiamen-weekend',
    title: '厦门周末两日',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我排一个厦门周末两日行程：两个人，周六早到周日晚走，预算 3000 元，想逛老城区和海边，不要排满，给出步行路线、两家本地小吃店和雨天备选。',
  },
  {
    id: 'chengdu-food',
    title: '成都三天吃货路线',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我排一份成都三天吃货路线：两个人，预算 4000 元，爱吃辣但受不了太麻，按早中晚安排餐馆和周边可逛的地方，每天步行距离控制在 8 公里内。',
  },
  {
    id: 'chongqing-city',
    title: '重庆三天怎么玩',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我安排重庆三天行程：两个人，预算 4500 元，想看洪崖洞、老街和江景，少爬坡，按天给出交通方式、避坑提醒和两家本地火锅店的选法。',
  },
  {
    id: 'xian-history',
    title: '西安四天历史线',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我排西安四天历史线：两个人，预算 5000 元，对秦汉唐历史感兴趣，按天安排兵马俑、城墙、博物馆和一条老街，说明每个点的建议停留时长和最佳时段。',
  },
  {
    id: 'hangzhou-slow',
    title: '杭州两天慢游',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我安排杭州两天慢游：一个人，预算 1500 元，住在西湖附近，想走人少的湖边路线，按半天给出行程，附三家不排队的本地餐馆和雨天替代方案。',
  },
  {
    id: 'suzhou-garden',
    title: '苏州园林一日',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我排一条苏州园林一日路线：两个人，预算 800 元，看两到三个园林，希望避开人流高峰，给出先后顺序、交通方式、门票预约提醒和中午吃饭的片区。',
  },
  {
    id: 'beijing-classic',
    title: '北京五天经典路线',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我排北京五天路线：两个人，第一次来，预算 8000 元，想看故宫、长城和胡同，按天安排并标出预约时间点和每天步行强度，给两条避开人流的建议。',
  },
  {
    id: 'shanghai-citywalk',
    title: '上海城市漫步两日',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我设计上海城市漫步两日：一个人，预算 2000 元，喜欢老建筑和小店，两条路线各 6 公里左右，给每段路的看点、休息点和下雨时的室内替代。',
  },
  {
    id: 'guilin-yangshuo',
    title: '桂林阳朔四天',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我安排桂林阳朔四天：两个人，预算 6000 元，想看漓江和田园风光，按天给出交通衔接、住宿选择和竹筏或骑行的安排，标出旺季需提前订的项目。',
  },
  {
    id: 'zhangjiajie',
    title: '张家界三天路线',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我排张家界三天路线：两个人，预算 6000 元，体力一般，想覆盖国家森林公园和天门山，按天给出索道与步行的取舍、住宿位置和天气备选方案。',
  },
  {
    id: 'huangshan',
    title: '黄山两天一晚',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我安排黄山两天一晚：两个人，预算 3500 元，想看日出但不想太赶，给出上山路线、山顶住宿选择、看日出的时间点和备用的下山路线。',
  },
  {
    id: 'lijiang',
    title: '丽江四天怎么玩',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我排丽江四天行程：两个人，预算 6000 元，想去古城、雪山和一次周边村落，节奏松，按天给出交通、门票预约和高原注意事项。',
  },
  {
    id: 'lhasa-trip',
    title: '拉萨六天适应路线',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我安排拉萨六天行程：一个人，预算 9000 元，第一次上高原，前两天只做适应，之后安排布达拉宫和周边寺庙，按天给出活动和休息安排，标出海拔变化。',
  },
  {
    id: 'dunhuang',
    title: '敦煌三天深度',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我排敦煌三天行程：两个人，预算 5000 元，重点看莫高窟和鸣沙山，按天给出预约时段、交通方式和避开正午高温的安排，附一份防晒清单。',
  },
  {
    id: 'harbin-ice',
    title: '哈尔滨冬季三天',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我安排哈尔滨冬季三天：两个人，预算 6000 元，1 月出行，想看冰雪和俄式建筑，按天给出室内外穿插的路线，标出需要提前买的门票和保暖注意。',
  },
  {
    id: 'qingdao-coast',
    title: '青岛海边三日',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我排青岛海边三日：两个人，预算 4000 元，想沿海骑行和吃海鲜，按天给路线和餐馆价格区间，说明哪几段路适合步行、哪些要打车。',
  },
  {
    id: 'ningxia-desert',
    title: '宁夏沙漠三日',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我安排宁夏三日：两个人，预算 4000 元，想体验沙漠和黄河，按天给出交通、住宿位置和项目选择，说明哪些项目需要提前预约、哪些受天气影响。',
  },
  {
    id: 'wuyuan-village',
    title: '婺源乡村两日',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我排婺源乡村两日：两个人，预算 2500 元，3 月看油菜花，按天给出村落顺序、交通方式和避开团队的时段，说明花期不确定时的备选村落。',
  },
  {
    id: 'changbaishan',
    title: '长白山三天',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我安排长白山三天：两个人，预算 5000 元，想上天池和泡温泉，按天给出行程、交通接驳和天气备选，标出天池能见度的判断方式和退票规则。',
  },
  {
    id: 'business-trip',
    title: '出差行程单',
    category: '出差',
    cover: 'travel',
    prompt:
      '帮我排一份出差行程单：下周二到周四去深圳开三天会，从上海出发，按天列出航班时间、酒店位置、会议地点和往返缓冲，最后列出需要提前预订的事项。',
  },
  {
    id: 'rail-loop',
    title: '高铁串三城',
    category: '出行',
    cover: 'travel',
    prompt:
      '帮我设计一条高铁串三城的四天路线：从南京出发，去苏州和杭州，两个人，预算 4000 元，按天给出车次时段、住宿位置和每城的半日行程。',
  },
  {
    id: 'red-eye',
    title: '红眼航班恢复方案',
    category: '出行',
    cover: 'travel',
    prompt:
      '帮我排一份红眼航班后的恢复安排：周五凌晨两点落地，周六上午要开会，给出当天补觉时段、饮食建议和会议前的准备顺序，尽量不影响状态。',
  },
  {
    id: 'roadtrip-packing',
    title: '自驾行李清单',
    category: '出行',
    cover: 'travel',
    prompt:
      '帮我列一份自驾行李清单：四个人五天，走川西高原，后备箱空间一般，按证件、衣物、药品、车辆用品、食物五类给出清单，标注哪些可到当地再买。',
  },
  {
    id: 'camping-plan',
    title: '露营两日准备',
    category: '户外',
    cover: 'travel',
    prompt:
      '帮我做一份露营两日准备清单：两个家庭四个人，自驾去营地，10 月，预算 1500 元，按装备、食材、药品、娱乐分组，附一份出发前的检查顺序。',
  },
  {
    id: 'hiking-day',
    title: '一日徒步计划',
    category: '户外',
    cover: 'travel',
    prompt:
      '帮我排一次一日徒步：6 个人，单程 8 公里，累计爬升 500 米，放在周六，给出时间表、补给点、下撤路线和必须带的装备，说明天气变差的判断标准。',
  },
  {
    id: 'city-hike',
    title: '城市徒步路线',
    category: '户外',
    cover: 'travel',
    prompt:
      '帮我设计一条城市徒步路线：起点在地铁站附近，全程 10 公里，半天走完，沿途有树荫和两处洗手间，给出分段里程、补水点和可随时退出的路口。',
  },
  {
    id: 'cycling-route',
    title: '周末骑行路线',
    category: '户外',
    cover: 'travel',
    prompt:
      '帮我排一条周末骑行路线：公路车，两人，单程 40 公里，车少路平，给出出发时间、补给点、返程方式和雨后改线的备选。',
  },
  {
    id: 'packing-weather',
    title: '按天气打包',
    category: '出行',
    cover: 'travel',
    prompt:
      '帮我按天气打包：目的地昼夜温差 10 到 25 度，四天，会有一天下雨，按衣物、鞋、雨具、药品给出清单，说明叠穿方案和不必带的东西。',
  },
  {
    id: 'visa-materials',
    title: '申根签证材料清单',
    category: '出行',
    cover: 'travel',
    prompt:
      '帮我列一份申根短期签证材料清单：第一次申请，个人旅游，八天行程，按身份证明、资金证明、行程证明、保险四类列出材料，标注有效期和常见退件原因。',
  },
  {
    id: 'trip-budget',
    title: '旅行预算表',
    category: '出行',
    cover: 'travel',
    prompt:
      '帮我做一份旅行预算表：五天四晚，两个人，总预算 8000 元，按交通、住宿、餐饮、门票、购物、备用金六项给出比例和金额，附一句超支时的调整顺序。',
  },
  {
    id: 'travel-insurance',
    title: '旅行保险怎么选',
    category: '出行',
    cover: 'travel',
    prompt:
      '帮我梳理旅行保险的选择要点：八天境外行程，一个人，关注医疗、航班延误和行李丢失三项，给出保额区间、免赔额影响和三个容易忽略的条款。',
  },
  {
    id: 'trip-with-kids',
    title: '带娃出行准备',
    category: '家庭',
    cover: 'travel',
    prompt:
      '帮我做一份带 3 岁孩子出行准备清单：高铁四小时，三天行程，按证件、喂养、安抚、药品分组，给出车厢里的哄娃安排和到站后的节奏建议。',
  },
  {
    id: 'trip-with-elder',
    title: '带老人出行',
    category: '家庭',
    cover: 'travel',
    prompt:
      '帮我安排带老人出行：父母 70 岁左右，四天行程，腿脚一般，按天给出步行量、休息点和就近医疗位置，说明哪些景点不适合、怎么和老人沟通节奏。',
  },
  {
    id: 'pet-care',
    title: '出差宠物照看',
    category: '生活',
    cover: 'travel',
    prompt:
      '帮我做一份出差期间的猫咪照看方案：出差四天，一只成年猫，按喂食、饮水、猫砂、陪玩列出每日安排，给出托付朋友或请人上门的取舍和交接清单。',
  },
  {
    id: 'moving',
    title: '搬家前两周清单',
    category: '生活',
    cover: 'travel',
    prompt:
      '帮我列一份同城搬家准备清单：一个人住一居室，月底搬，养了一只猫，预算 2000 元，按搬家前 14 天倒排，每项写清做什么、找谁做、大概花费，最后给当天顺序。',
  },
  {
    id: 'rental-check',
    title: '租房看房清单',
    category: '生活',
    cover: 'travel',
    prompt:
      '帮我列一份租房看房清单：一居室，预算 4000 元以内，按房屋硬件、水电、周边、合同四类给出检查项，标出哪些问题必须在签约前核实。',
  },
  {
    id: 'rental-contract',
    title: '租房合同要点',
    category: '生活',
    cover: 'travel',
    prompt:
      '帮我梳理租房合同要点：整租一年，押一付三，按付款、维修责任、退租、转租、违约五块列出要写清的内容和常见模糊表述，标出三处要重点核对。',
  },
  {
    id: 'renovation-budget',
    title: '装修预算分配',
    category: '生活',
    cover: 'travel',
    prompt:
      '帮我做一份装修预算分配：80 平米旧房翻新，总预算 20 万，按水电、泥木、油漆、主材、家具、家电六项给出比例和金额，指出最容易超支的两项。',
  },
  {
    id: 'small-home',
    title: '小户型收纳方案',
    category: '生活',
    cover: 'travel',
    prompt:
      '帮我做一份小户型收纳方案：50 平米一居，两个人住，东西多，按玄关、厨房、卧室、卫生间给出具体收纳方式和大概花费，说明哪三件家具可以省。',
  },
  {
    id: 'deep-clean',
    title: '春节前大扫除计划',
    category: '生活',
    cover: 'travel',
    prompt:
      '帮我排一份春节前大扫除计划：90 平米三居，两个人干两天，按房间和物品类型拆成清单，标注先后顺序、需要提前买的耗材和可以最后做的事。',
  },
  {
    id: 'home-workout',
    title: '四周在家练的计划',
    category: '健身',
    cover: 'travel',
    prompt:
      '帮我做一份四周在家健身计划：久坐上班族，每周三次，每次 30 分钟，没有器械，目标是减脂和缓解腰背僵硬，按周给出动作、组数、次数和渐进方式。',
  },
  {
    id: 'run-5k',
    title: '八周跑完五公里',
    category: '健身',
    cover: 'travel',
    prompt:
      '帮我排八周跑步计划：现在只能连续跑 1 公里，每周三次，目标是八周后不停顿跑完 5 公里，按周给出配速、距离和休息日安排，说明疼痛时怎么调整。',
  },
  {
    id: 'stretch-routine',
    title: '十分钟拉伸流程',
    category: '健身',
    cover: 'travel',
    prompt:
      '帮我排一套十分钟拉伸流程：每天久坐 8 小时，重点是颈肩、腰和髋，按顺序给出动作、时长和呼吸提示，说明哪些动作不要勉强到位。',
  },
  {
    id: 'sleep-reset',
    title: '两周睡眠调整',
    category: '健康',
    cover: 'travel',
    prompt:
      '帮我做一份两周睡眠调整计划：现在凌晨一点睡、早上八点起，想提前到十一点半睡，按周给出作息、光照、咖啡因和睡前一小时的安排，不涉及药物建议。',
  },
  {
    id: 'meal-prep',
    title: '一周备餐方案',
    category: '生活',
    cover: 'travel',
    prompt:
      '帮我做一份一周备餐方案：一个人，工作日中午带饭，周日下午备餐两小时，预算每周 300 元，给出采购清单、四道可复热的菜和分装保存方法。',
  },
  {
    id: 'fat-loss-meal',
    title: '减脂餐七天',
    category: '健康',
    cover: 'travel',
    prompt:
      '帮我排七天减脂餐：两个人，在家做，每天三餐热量约 1600 千卡，食材在普通超市能买到，给出每天菜单、采购清单和两道快手菜的做法。',
  },
  {
    id: 'high-protein',
    title: '高蛋白食谱',
    category: '健康',
    cover: 'travel',
    prompt:
      '帮我设计一周高蛋白食谱：健身人群，每天目标 120 克蛋白，不吃牛肉，给出三餐加一次加餐的搭配、每餐蛋白估算和三种省时的做法。',
  },
  {
    id: 'quick-breakfast',
    title: '十分钟早餐',
    category: '生活',
    cover: 'travel',
    prompt:
      '帮我出十份十分钟能做完的早餐：上班族，一个人，食材常见，每份给出材料、步骤和大致热量，其中三份可以前一晚准备好。',
  },
  {
    id: 'kid-lunch',
    title: '小学生午餐便当',
    category: '家庭',
    cover: 'travel',
    prompt:
      '帮我设计五天小学生午餐便当：孩子 8 岁，不吃辣，每天一荤一素加主食，给出菜单、前一晚能准备的部分和保温与食品安全注意事项。',
  },
  {
    id: 'party-plan',
    title: '生日派对筹备',
    category: '家庭',
    cover: 'travel',
    prompt:
      '帮我做一份生日派对筹备清单：孩子 6 岁，请 8 个小朋友，在家里办两小时，按提前两周到当天的倒排给出布置、食物、活动和应急项。',
  },
  {
    id: 'wedding-plan',
    title: '婚礼筹备清单',
    category: '家庭',
    cover: 'travel',
    prompt:
      '帮我列一份婚礼筹备清单：50 人小型婚礼，预算 8 万，提前六个月开始，按时间倒排给出场地、摄影、流程、服装和证件五条线各自的关键节点。',
  },
  {
    id: 'anniversary',
    title: '纪念日怎么安排',
    category: '生活',
    cover: 'travel',
    prompt:
      '帮我安排一次结婚纪念日：两个人，预算 1500 元，一个晚上加第二天半天，不想太吵闹，给出晚餐选择思路、一个安静的行程和一份小礼物建议。',
  },
  {
    id: 'family-meeting',
    title: '家庭会议怎么开',
    category: '家庭',
    cover: 'travel',
    prompt:
      '帮我设计一次家庭会议：四口人，议题是暑假安排和家务分工，时长 40 分钟，给出议程、发言顺序、记录方式和达成共识的收尾办法。',
  },
  {
    id: 'elder-checkup',
    title: '老人陪诊准备',
    category: '家庭',
    cover: 'travel',
    prompt:
      '帮我做一份老人陪诊准备：父亲 72 岁，去医院复查血压和血糖，按证件、病历、要问医生的问题、来回交通和回家后的注意事项列清单。',
  },
  {
    id: 'newborn-list',
    title: '新生儿用品清单',
    category: '家庭',
    cover: 'travel',
    prompt:
      '帮我列一份新生儿头三个月用品清单：第一次当父母，预算 6000 元，按喂养、睡眠、洗护、出行分类，标注哪些必买、哪些可以先不买。',
  },
  {
    id: 'kid-schedule',
    title: '小学生作息表',
    category: '家庭',
    cover: 'travel',
    prompt:
      '帮我排一份小学生作息表：三年级，晚上九点半睡，需要留出写作业、练琴和户外时间，按工作日和周末分别给出时间块和弹性空间。',
  },
  {
    id: 'exam-prep',
    title: '两个月备考计划',
    category: '学习',
    cover: 'travel',
    prompt:
      '帮我排两个月备考计划：目标是通过一门职业资格考试，每天可用两小时，周末四小时，按周给出章节分配、做题量、复习节奏和两次模拟安排。',
  },
  {
    id: 'language-plan',
    title: '三个月英语学习',
    category: '学习',
    cover: 'travel',
    prompt:
      '帮我排三个月英语学习计划：目标是把口语从能读不会说提到能开会表达，每天 40 分钟，按周给出输入、跟读、复述和复盘的分配，附一份自测方式。',
  },
  {
    id: 'skill-roadmap',
    title: '转岗学习路线',
    category: '学习',
    cover: 'travel',
    prompt:
      '帮我排一份转岗学习路线：从测试转开发，六周，每天两小时，按周给出语言基础、项目实践、代码阅读和三份可交付的小作业。',
  },
  {
    id: 'presentation-skill',
    title: '汇报表达练习',
    category: '学习',
    cover: 'travel',
    prompt:
      '帮我排四周汇报表达练习：目标是讲清楚一个技术方案，每周三次、每次 20 分钟，给出练习内容、录音复盘方法和第四周的一次完整演练。',
  },
  {
    id: 'excel-weekly',
    title: '周报自动汇总表',
    category: '表格',
    cover: 'data',
    prompt:
      '帮我设计一套自动汇总的周报表：每天记录各渠道曝光、点击、花费和成交额，要能按周汇总并算点击率、转化率和投入产出比，给出表头、公式和一行示例数据。',
  },
  {
    id: 'pivot-steps',
    title: '透视表三步上手',
    category: '表格',
    cover: 'data',
    prompt:
      '教我做一个透视表：一张含日期、销售、地区、产品的明细表，目标是按地区看月度销售额和同比，给出三步操作、字段摆放位置和一个常见坑。',
  },
  {
    id: 'lookup-multi',
    title: '多条件查找公式',
    category: '表格',
    cover: 'data',
    prompt:
      '帮我写多条件查找公式：在明细表里按「姓名加月份」匹配一条记录，给出 XLOOKUP 和 INDEX 加 MATCH 两种写法，说明旧版本不支持时怎么降级。',
  },
  {
    id: 'sheet-clean',
    title: '表格清洗步骤',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我列一份表格清洗步骤：一份 5000 行的手工台账，处理空格、重复行、日期格式和金额文本，按顺序给出操作和一列清洗后的核对方法。',
  },
  {
    id: 'dedupe-rule',
    title: '去重规则怎么定',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我想清楚去重规则：一张订单表里有同一用户多次下单和重复上报，给出三种去重口径的差异、各自适用场景和如何在表里标记重复来源。',
  },
  {
    id: 'date-normalize',
    title: '日期格式统一',
    category: '表格',
    cover: 'data',
    prompt:
      '帮我统一日期格式：一列里混着 2026/11/13、2026.11.13 和 11-13 三种写法，给出批量转换步骤、转换后的校验方法，以及遇到非法日期怎么定位。',
  },
  {
    id: 'chart-choice',
    title: '图表怎么选',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我做一份图表选型说明：常见十种分析目的各推荐一种图表，覆盖看趋势、比大小、看构成、看分布，说明为什么不用另一种，每条配一句话例子。',
  },
  {
    id: 'one-page-dashboard',
    title: '一页经营看板',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我设计一页经营看板：面向 20 人小团队，包含收入、成本、订单量、客单价四个指标，给出布局、指标卡和趋势图的组合，以及每周更新的操作步骤。',
  },
  {
    id: 'gantt-sheet',
    title: '表格做甘特图',
    category: '表格',
    cover: 'data',
    prompt:
      '帮我在表格里做甘特图：项目 20 个任务，有开始和结束日期，给出条件格式的具体规则、时间轴设置和标出延期任务的方法。',
  },
  {
    id: 'home-ledger',
    title: '家庭记账表',
    category: '表格',
    cover: 'data',
    prompt:
      '帮我设计一份家庭记账表：两个人共同记录，按日期、类别、金额、支付方式、备注，能自动出月度汇总和分类占比，给出表头、公式和使用约定。',
  },
  {
    id: 'quote-sheet',
    title: '报价单模板',
    category: '表格',
    cover: 'data',
    prompt:
      '帮我做一份报价单模板：服务类项目，包含项目、数量、单价、折扣、小计、税额和合计，说明如何用公式避免手动改错，以及打印时的格式设置。',
  },
  {
    id: 'inventory-sheet',
    title: '库存表怎么做',
    category: '表格',
    cover: 'data',
    prompt:
      '帮我设计一份库存表：约 200 个商品，记录入库、出库和结存，能自动算当前库存并高亮低于安全库存的项，给出表结构、公式和每周盘点流程。',
  },
  {
    id: 'attendance-sheet',
    title: '考勤统计表',
    category: '表格',
    cover: 'data',
    prompt:
      '帮我做一份考勤统计表：15 人团队，记录打卡时间并自动算出迟到、早退和加班时长，给出公式、跨天处理办法和月底汇总的方式。',
  },
  {
    id: 'kpi-score',
    title: '团队 KPI 打分表',
    category: '表格',
    cover: 'data',
    prompt:
      '帮我设计一份 KPI 打分表：6 人团队，每人 4 个指标，含权重、目标值、实际值和得分，合计自动汇总并支持按季度复制，说明权重如何校验。',
  },
  {
    id: 'csv-split',
    title: '大 CSV 拆分',
    category: '数据',
    cover: 'data',
    prompt:
      '告诉我怎么拆分大 CSV：文件 200 万行，需要按地区拆成多个文件，给出用表格工具和命令行两种做法，说明拆分后如何校验行数没有丢。',
  },
  {
    id: 'csv-merge',
    title: '多文件合并',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我合并多个 CSV：一个文件夹里 30 个结构相同的销售文件，需要合并并加一列来源文件名，给出命令行写法和表格操作写法，以及表头不一致时的处理。',
  },
  {
    id: 'rename-photos',
    title: '批量改名图片',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写一个批量重命名图片的 Python 脚本：按拍摄日期改成 2026-11-13_001.jpg，递归子文件夹，重名自动跳过，默认只预览、加参数才执行，附运行方法。',
  },
  {
    id: 'pdf-merge',
    title: 'PDF 合并与拆分',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写一个处理 PDF 的小脚本：把一个目录里的 PDF 按文件名顺序合并，并支持按页码区间拆出指定几页，给出完整代码、依赖安装和三条使用注意。',
  },
  {
    id: 'image-compress',
    title: '批量压缩图片',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写一个批量压缩图片的脚本：把目录里超过 2MB 的 JPG 压到 500KB 以内，保持原分辨率，输出到新目录，默认不覆盖原文件，给出代码和效果核对方式。',
  },
  {
    id: 'file-organize',
    title: '文件夹整理脚本',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写一个整理下载文件夹的脚本：按扩展名分组移动到子目录，超过 30 天未访问的文件移到归档目录，先输出预览清单再确认执行。',
  },
  {
    id: 'backup-script',
    title: '定时备份脚本',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写一个本地备份脚本：每周把指定目录打包成带日期的压缩包，保留最近八份，自动删除更早的，给出脚本、定时配置写法和一次恢复演练步骤。',
  },
  {
    id: 'log-parse',
    title: '日志统计脚本',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写一个日志统计脚本：从 Nginx 访问日志里统计每小时请求数、前十个访问 IP 和 4xx 比例，输出成表格，给出代码和一段示例输出格式。',
  },
  {
    id: 'retention-sql',
    title: '留存率 SQL',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写留存率查询 SQL：表含 user_id 和 login_date，算次日、7 日和 30 日留存，给出完整查询、口径说明和两个容易算错的点。',
  },
  {
    id: 'funnel-sql',
    title: '漏斗转化 SQL',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写漏斗转化 SQL：事件表含 user_id、event、time，算从浏览到下单五个步骤的转化率，给出查询、步骤定义说明和如何排除重复事件。',
  },
  {
    id: 'cohort-sql',
    title: '同期群分析 SQL',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写同期群分析 SQL：按用户首单月份分组，看之后每个月的复购人数，输出成矩阵形式，给出查询和结果如何读的说明。',
  },
  {
    id: 'topn-sql',
    title: '分组取前 N',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写分组取前 N 的 SQL：按地区分组取销售额前三的商品，给出窗口函数写法、旧版本 MySQL 的替代写法，以及并列名次如何处理。',
  },
  {
    id: 'dedupe-sql',
    title: '查找重复数据',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写查重复数据的 SQL：找出同一手机号对应多个用户 ID 的记录，列出重复组、出现次数和最早一条，说明去重前要核实的三个情况。',
  },
  {
    id: 'window-sql',
    title: '窗口函数示例',
    category: '代码',
    cover: 'data',
    prompt:
      '给我五个实用的窗口函数示例：累计求和、组内排名、环比、首末值、去重编号，每个给一段改一下表名就能运行的 SQL 和一句用途说明。',
  },
  {
    id: 'index-advice',
    title: '索引怎么建',
    category: '技术',
    cover: 'data',
    prompt:
      '帮我梳理建索引的判断：一张百万行的订单表，常用按用户和日期查询，给出适合的联合索引顺序、为什么这么排、以及三个会失效的写法。',
  },
  {
    id: 'slow-query',
    title: '慢查询排查步骤',
    category: '技术',
    cover: 'data',
    prompt:
      '给我一套慢查询排查步骤：从发现慢到确认原因，按执行计划、数据量、索引、返回列、锁等待五步给出具体命令和每步要看什么。',
  },
  {
    id: 'schema-review',
    title: '表结构评审要点',
    category: '技术',
    cover: 'data',
    prompt:
      '帮我列一份表结构评审清单：新建一张业务主表，覆盖主键、字段类型、空值、时间字段、状态枚举、扩展性和索引，每条给一句判断标准。',
  },
  {
    id: 'ab-plan',
    title: 'A/B 测试方案',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我写一份 A/B 测试方案：测试新的注册引导页，按假设、分组、样本量、指标、观察周期和停止规则六部分写，说明怎么避免提前看结果就下结论。',
  },
  {
    id: 'ab-calc',
    title: '显著性怎么算',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我说明显著性怎么算：两组转化率对比，给出公式、用表格函数的写法，以及样本量不足时该怎么描述结论才算准确。',
  },
  {
    id: 'metric-tree',
    title: '指标拆解',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我拆解一个指标：目标是提升月度成交总额，按流量、转化率、客单价、复购四层拆成可监控的子指标，每个子指标给出数据来源和一条可能的影响因素。',
  },
  {
    id: 'data-dict',
    title: '数据字典模板',
    category: '数据',
    cover: 'data',
    prompt:
      '给我一份数据字典模板：字段名、含义、类型、取值范围、计算口径、来源表、负责人七列，配一行示例，并说明更新时怎么记录版本。',
  },
  {
    id: 'chart-color',
    title: '图表配色建议',
    category: '数据',
    cover: 'data',
    prompt:
      '给我一套图表配色建议：一份内部周报用，最多四个系列，给出拿来就能用的色值、深浅顺序和强调色的用法，说明色盲友好时要避开的组合。',
  },
  {
    id: 'dashboard-metrics',
    title: '看板指标设计',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我设计看板指标：面向一线客服主管，每天关注工单量、首次响应时长、解决率、满意度，给出指标定义、更新频率和异常阈值的设定方式。',
  },
  {
    id: 'api-doc',
    title: '接口文档模板',
    category: '技术',
    cover: 'data',
    prompt:
      '给我一份接口文档模板：包含路径、方法、鉴权、请求参数表、返回字段表、错误码和调用示例，配一段示例，说明哪些信息最容易被漏写。',
  },
  {
    id: 'regex-phone',
    title: '手机号正则',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写匹配中国大陆手机号的正则：给出严格版本和宽松版本，说明两者差异，配三个应该匹配和三个不应该匹配的例子，并说明服务端不能只靠它校验。',
  },
  {
    id: 'regex-date',
    title: '日期正则',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写匹配日期格式的正则：目标格式是 2026-11-13 这样的写法，要拒绝 2 月 30 日这类值，给出正则、能拦什么不能拦什么，以及该补哪些校验。',
  },
  {
    id: 'git-recover',
    title: '误提交怎么救',
    category: '技术',
    cover: 'data',
    prompt:
      '给我一套 Git 误操作恢复步骤：分别覆盖提交错分支、误 reset、删错文件未提交、rebase 冲突放弃四种情况，每种给出命令和恢复前的备份动作。',
  },
  {
    id: 'git-rebase',
    title: '变基操作说明',
    category: '技术',
    cover: 'data',
    prompt:
      '帮我写一份 rebase 操作说明：把功能分支变基到主干，解释每一步在做什么、冲突时怎么继续，以及什么时候不该用变基。',
  },
  {
    id: 'git-hooks',
    title: 'pre-commit 钩子',
    category: '技术',
    cover: 'data',
    prompt:
      '帮我写一个 pre-commit 钩子：提交前跑格式化、类型检查和单测，任一失败就阻止提交，给出脚本内容、安装方式和跳过钩子的规范。',
  },
  {
    id: 'shell-batch',
    title: 'Shell 批量处理',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写一段 Shell 批量处理：把一个目录里名含空格的图片重命名去掉空格并统一转小写，先打印将要执行的操作，带 preview 参数控制是否真的执行。',
  },
  {
    id: 'cron-guide',
    title: '定时任务怎么写',
    category: '技术',
    cover: 'data',
    prompt:
      '帮我写清定时任务配置：每天早上 9 点、每周一、每月 1 日各给一条 cron 表达式，说明字段含义、时区影响和日志要写到哪里。',
  },
  {
    id: 'docker-compose',
    title: '本地起服务',
    category: '技术',
    cover: 'data',
    prompt:
      '给我一份 docker-compose 示例：本地起一个 Web 服务和 PostgreSQL，带数据卷和环境变量文件，说明端口冲突时怎么改、怎么清数据重来。',
  },
  {
    id: 'nginx-proxy',
    title: '反向代理配置',
    category: '技术',
    cover: 'data',
    prompt:
      '给我一份 Nginx 反向代理配置：把域名转发到本机 3000 端口，开压缩和缓存，说明 HTTPS 证书位置和常见 502 的排查顺序。',
  },
  {
    id: 'ssh-config',
    title: 'SSH 配置与跳板',
    category: '技术',
    cover: 'data',
    prompt:
      '帮我写一份 SSH 配置：三台机器分别用密钥登录，其中一台需经跳板，给出 config 文件写法、权限要求和连接测试命令。',
  },
  {
    id: 'python-env',
    title: 'Python 虚拟环境',
    category: '技术',
    cover: 'data',
    prompt:
      '帮我理清 Python 依赖管理：新建项目时怎么创建虚拟环境、锁定依赖版本、以及换机器复现环境的步骤，说明三个常见踩坑。',
  },
  {
    id: 'ts-type',
    title: 'TS 类型怎么设计',
    category: '技术',
    cover: 'data',
    prompt:
      '帮我设计一组 TypeScript 类型：描述一个接口返回的订单列表，含可选字段和状态枚举，给出便于后续演进的写法，说明什么时候用联合类型而不是布尔标记。',
  },
  {
    id: 'unit-test-list',
    title: '单测用例清单',
    category: '技术',
    cover: 'data',
    prompt:
      '帮我列一份单测用例清单：被测函数是金额计算，含折扣和税费，覆盖正常、边界、异常和舍入四类，每条写明输入和期望输出。',
  },
  {
    id: 'code-review',
    title: '代码评审清单',
    category: '技术',
    cover: 'data',
    prompt:
      '给我一份代码评审清单：日常 PR 评审用，覆盖正确性、边界、错误处理、可读性、测试和安全，每条给一个具体要看的点，避免空泛意见。',
  },
  {
    id: 'refactor-plan',
    title: '重构计划怎么写',
    category: '技术',
    cover: 'data',
    prompt:
      '帮我写一份重构计划：把一个 2000 行的支付模块拆成三块，按现状、目标、拆分顺序、每步如何验证、回滚方案五段写，说明怎么避免一次改太多。',
  },
  {
    id: 'error-handling',
    title: '错误处理规范',
    category: '技术',
    cover: 'data',
    prompt:
      '帮我写一份错误处理规范：前后端各给三条规则，说明什么该抛出、什么该降级、什么该提示用户，配两个反例说明现状问题。',
  },
  {
    id: 'cli-tool',
    title: '命令行小工具',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写一个命令行小工具：统计指定目录下各类型文件的数量和总大小，支持排除目录，输出按大小排序的表格，给出完整代码和使用示例。',
  },
  {
    id: 'scraping-plan',
    title: '合规采集方案',
    category: '技术',
    cover: 'data',
    prompt:
      '帮我评估一个采集方案：需要定期获取某网站公开文章列表，说明要核对的 robots 与条款、限速和缓存策略，给出只抓公开页面的思路和不建议做的做法。',
  },
  {
    id: 'json-flatten',
    title: 'JSON 转表格',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我写脚本把 JSON 转成表格：一份嵌套三层的接口返回，需要拍平成一行一条记录，说明数组字段怎么处理、列名怎么生成，给出代码和示例输出。',
  },
  {
    id: 'time-log',
    title: '时间统计方案',
    category: '效率',
    cover: 'data',
    prompt:
      '帮我设计一套时间统计方案：每天记录做事类别，按周汇总，用表格实现，给出类别定义、填写规则和一份周报模板，说明怎么避免记录本身耗时太多。',
  },
  {
    id: 'budget-split',
    title: '月入一万五怎么分',
    category: '预算',
    cover: 'data',
    prompt:
      '帮我做一份月入 15000 元的预算分配：二线城市，房租房贷共 4000 元，一个人生活，希望每月存下 3000 元，按比例给出各项额度、具体金额和记账模板。',
  },
  {
    id: 'subscription-audit',
    title: '订阅清理',
    category: '预算',
    cover: 'data',
    prompt:
      '帮我做一次订阅清理：列出视频、音乐、云存储、软件四类共 12 项月度订阅，给出按使用频率和替代方案的取舍顺序，以及清理后每月能省多少的算法。',
  },
  {
    id: 'price-compare',
    title: '比价表怎么做',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我设计一份比价表：同一件商品在五个渠道的价格、运费、到货时间和售后政策，给出表结构、要归一化的口径和一条判断综合成本的公式。',
  },
  {
    id: 'survey-stats',
    title: '问卷结果统计',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我统计问卷结果：200 份回收，含单选、量表和多选，给出各题型汇总方式、多选题的分母口径和三条写结论时的注意事项。',
  },
  {
    id: 'grading-sheet',
    title: '评分表设计',
    category: '数据',
    cover: 'data',
    prompt:
      '帮我设计一份评分表：用于评审 10 份方案，五个维度各 5 分，加权后排序，给出表格结构、权重设定依据和怎么处理评分人标准不一致。',
  },
  {
    id: 'seating-plan',
    title: '排座位怎么算',
    category: '效率',
    cover: 'data',
    prompt:
      '帮我排一次会议座位：40 人，8 张圆桌，需要按部门打散、把有协作关系的两人分开，给出排布思路、用表格实现的方法和冲突检查方式。',
  },
  {
    id: 'shift-schedule',
    title: '排班表设计',
    category: '效率',
    cover: 'data',
    prompt:
      '帮我设计一份排班表：12 人三班倒，每天需要 4 人在岗，满足连续休息和夜班轮换，给出需求约束、表格结构和排完之后的自检清单。',
  },
  {
    id: 'gantt-track',
    title: '项目进度跟踪表',
    category: '效率',
    cover: 'data',
    prompt:
      '帮我设计一份项目进度跟踪表：8 人团队、三个月周期，记录任务、负责人、计划与实际完成日，能自动标红延期，给出表结构、公式和每周同步流程。',
  },
];

/**
 * 一次取三条：封面类别各一条，保证卡片图文不重样，再随机决定左右顺序。
 */
export function chooseHomeRecommendations(): HomeRecommendation[] {
  const selected = (['report', 'travel', 'data'] as const).map(cover => {
    const options = HOME_RECOMMENDATIONS.filter(task => task.cover === cover);
    return options[Math.floor(Math.random() * options.length)];
  });
  for (let i = selected.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [selected[i], selected[j]] = [selected[j], selected[i]];
  }
  return selected;
}
export const LAUNCH_RECOMMENDATIONS = chooseHomeRecommendations();
