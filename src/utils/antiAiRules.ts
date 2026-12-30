export interface AntiAiRuleSpec {
  id: string;
  label: string;
  shortDesc: string;
  zhInstruction: string;
  enInstruction: string;
  defaultEnabled: boolean;
}

export const BUILTIN_ANTI_AI_RULES: AntiAiRuleSpec[] = [
  {
    id: 'no-empty-emotion',
    label: '禁空泛情绪直说',
    shortDesc: '用动作、停顿与感官外显情绪，少写“心中涌起震撼/复杂情绪”',
    zhInstruction:
      '禁止空泛地直接总结人物情绪（如“他心中涌起一阵难以言喻的震撼/复杂的情绪”），改用具体微动作、呼吸停顿、视线偏移或环境细节外显。',
    enInstruction:
      'Avoid abstract emotional summaries ("a wave of indescribable shock washed over him"); externalize emotion through concrete physical beats, pauses, and sensory perception.',
    defaultEnabled: true,
  },
  {
    id: 'no-ending-summary',
    label: '禁段尾升华总结腔',
    shortDesc: '不在段末或章尾强行拔高主题、说教或概括道理',
    zhInstruction:
      '禁止在段末或章尾强行做主题升华、道理总结或宿命感口号（如“命运的齿轮悄然转动”“这一刻他终于明白”），让场景停在具体画面或未决动作上。',
    enInstruction:
      'Do not close paragraphs or chapters with preachiness, thematic summaries, or grand fate clichés; end on concrete imagery or an unresolved beat.',
    defaultEnabled: true,
  },
  {
    id: 'no-exposition-dialogue',
    label: '禁台词替作者解释设定',
    shortDesc: '角色只说当下立场该说的话，不在对话中硬科普背景',
    zhInstruction:
      '禁止人物台词充当说明书去解释世界观或复述双方已知信息；对话应服从说话人的即时目的、隐瞒欲与情绪试探。',
    enInstruction:
      'Never use dialogue as an info-dump for lore both speakers already know; keep speech driven by immediate intent, evasion, and friction.',
    defaultEnabled: true,
  },
  {
    id: 'no-cliche-phrases',
    label: '压制高频 AI 套话',
    shortDesc: '避开“空气仿佛凝固”“嘴角勾起弧度”“不禁”“一时间”等高频模板词',
    zhInstruction:
      '刻意压制高频 AI 模板表达（如“空气仿佛凝固”“嘴角勾起一抹不易察觉的弧度”“眼中闪过一丝”“不禁”“一时间”“刹那间”），优先选用朴素准确的动词与名词。',
    enInstruction:
      'Suppress overused AI clichés ("the air seemed to freeze", "a faint smirk tugged at the corner of his lips", "a flicker of ... crossed her eyes"); favor plain, exact verbs.',
    defaultEnabled: true,
  },
  {
    id: 'vary-sentence-rhythm',
    label: '打破均匀排比句式',
    shortDesc: '长短句错落，避免连续三段结构雷同或机械排比',
    zhInstruction:
      '打破工整对称的排比与机械三段式；紧张处用短句切断，缓行处再放长句，避免连续段落采用相同的句式开头。',
    enInstruction:
      'Vary sentence length and paragraph cadence; break symmetrical triads and repetitive sentence openers.',
    defaultEnabled: false,
  },
  {
    id: 'show-subtext',
    label: '对话保留潜台词',
    shortDesc: '允许人物答非所问、欲言又止，不把动机一次性说透',
    zhInstruction:
      '重要交锋中的人物不必句句直白摊牌，允许避重就轻、借物指代与答非所问，用潜台词制造张力。',
    enInstruction:
      'Preserve subtext in tense exchanges; let characters deflect, withhold, or speak obliquely rather than stating motives plainly.',
    defaultEnabled: false,
  },
  {
    id: 'sensory-grounding',
    label: '场景落回具象感官',
    shortDesc: '锚定光线、气味、温度、器物触感，避免白屋子对话',
    zhInstruction:
      '避免真空环境下的纯对话，在关键节点自然带入光线、声响、材质触感或随身器物，让场景可感可触。',
    enInstruction:
      'Ground scenes in concrete light, sound, temperature, and physical props to prevent talking-head dialogue.',
    defaultEnabled: false,
  },
  {
    id: 'preserve-period-voice',
    label: '守住时代与题材语感',
    shortDesc: '按作品时代背景规避违和的现代网感词或公文腔',
    zhInstruction:
      '严格贴合作品时代与题材语感，规避违和的现代互联网黑话、心理咨询术语或报告式公文连接词（如“与此同时”“值得注意的是”“综上所述”）。',
    enInstruction:
      'Maintain period- and genre-appropriate diction; avoid anachronistic slang, therapy-speak, and essay transitions ("meanwhile", "notably", "in summary").',
    defaultEnabled: false,
  },
];

export const DEFAULT_ANTI_AI_RULE_IDS: string[] = BUILTIN_ANTI_AI_RULES.filter(
  (r) => r.defaultEnabled,
).map((r) => r.id);

export function resolveEffectiveAntiAiRuleIds(ruleIds?: string[]): string[] {
  if (ruleIds === undefined) return DEFAULT_ANTI_AI_RULE_IDS;
  const valid = new Set(BUILTIN_ANTI_AI_RULES.map((r) => r.id));
  return ruleIds.filter((id) => valid.has(id));
}

export function formatAntiAiRulesForPrompt(
  ruleIds: string[] | undefined,
  lang: 'zh' | 'en',
): string {
  const effective = resolveEffectiveAntiAiRuleIds(ruleIds);
  if (effective.length === 0) return '';
  const selected = BUILTIN_ANTI_AI_RULES.filter((r) => effective.includes(r.id));
  const lines = selected.map((r, idx) =>
    lang === 'en' ? `${idx + 1}. ${r.enInstruction}` : `${idx + 1}. ${r.zhInstruction}`,
  );
  return lang === 'en'
    ? `[Expression & Anti-AI Voice Constraints (expression layer only; never override plot facts)]\n${lines.join('\n')}`
    : `【去 AI 味表达约束（仅作用于文字表达，绝不改动剧情结构与事实）】\n${lines.join('\n')}`;
}

export interface AntiAiQuickSignal {
  phrase: string;
  count: number;
  category: string;
}

const CLICHE_PATTERNS: Array<{ re: RegExp; label: string; category: string }> = [
  { re: /空气仿佛凝固|仿佛时间静止/g, label: '空气仿佛凝固/时间静止', category: '高频模板' },
  { re: /嘴角勾起一抹|勾起一抹.*弧度/g, label: '嘴角勾起弧度', category: '高频模板' },
  { re: /眼中闪过一丝|眼底闪过一丝/g, label: '眼中闪过一丝', category: '高频模板' },
  { re: /心中涌起一[股阵]|难以言喻的/g, label: '空泛情绪直说', category: '情绪直说' },
  { re: /命运的齿轮|这一刻[，,]?他终于明白/g, label: '段尾升华总结腔', category: '总结腔' },
  { re: /与此同时|值得注意的是|总而言之/g, label: '公文连接词', category: '公文腔' },
];

/**
 * 零模型快速扫描正文中的常见 AI 表达痕迹，用于即刻预览与辅助审稿聚焦。
 */
export function scanAntiAiSignals(text: string): AntiAiQuickSignal[] {
  if (!text.trim()) return [];
  const hits: AntiAiQuickSignal[] = [];
  for (const item of CLICHE_PATTERNS) {
    const matches = text.match(item.re);
    if (matches && matches.length > 0) {
      hits.push({
        phrase: item.label,
        count: matches.length,
        category: item.category,
      });
    }
  }
  return hits;
}
