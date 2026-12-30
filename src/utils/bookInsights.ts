import { BookProject, BookVolume, WorkspaceStage } from '../types/novel';
import { countChineseAndWords } from './format';

export interface BookHealthFinding {
  id: string;
  severity: 'high' | 'medium' | 'info';
  kind:
    | 'dead-in-blueprint'
    | 'overdue-thread'
    | 'thread-beyond-target'
    | 'unrevealed-secret'
    | 'empty-blueprint'
    | 'consumed-item-in-blueprint'
    | 'unconfirmed-facts'
    | 'wiki-conflict';
  title: string;
  detail: string;
  targetStage: WorkspaceStage;
  chapterNumber?: number;
}

export interface VolumeBucket<T> {
  volume: BookVolume | null; // null 表示未分配到任何卷的章节
  items: T[];
}

/**
 * 将章节或蓝图按分卷区间分组；未定义分卷时返回 null 以便 UI 保持扁平列表。
 */
export function groupItemsByVolume<T extends { chapterNumber: number }>(
  items: T[],
  volumes?: BookVolume[],
): VolumeBucket<T>[] | null {
  if (!volumes || volumes.length === 0) return null;
  const sortedVolumes = [...volumes].sort((a, b) => a.startChapter - b.startChapter);
  const buckets: VolumeBucket<T>[] = sortedVolumes.map((volume) => ({
    volume,
    items: [],
  }));
  const unassigned: T[] = [];

  for (const item of items) {
    const idx = sortedVolumes.findIndex(
      (v) => item.chapterNumber >= v.startChapter && item.chapterNumber <= v.endChapter,
    );
    if (idx >= 0) {
      buckets[idx].items.push(item);
    } else {
      unassigned.push(item);
    }
  }

  if (unassigned.length > 0) {
    buckets.push({ volume: null, items: unassigned });
  }
  return buckets;
}

/**
 * 全书零 Token 静态一致性体检：
 * 检查已故角色误入后续蓝图、逾期伏笔、超总章数线索、过揭晓章仍全员盲区的秘密、以及有正文却缺蓝图核心字段的章节。
 */
export function runBookHealthAudit(book: BookProject): BookHealthFinding[] {
  const findings: BookHealthFinding[] = [];
  const currentWriteChapter = Math.max(
    1,
    book.chapters.find((c) => c.status === 'draft' || c.status === 'reopened')?.chapterNumber ??
      Math.max(0, ...book.chapters.map((c) => c.chapterNumber)),
  );

  // 1. 已故角色出现在死后章节的蓝图出场名单
  for (const ch of book.characters) {
    if (ch.alive || !ch.deathChapter) continue;
    for (const bp of book.blueprints) {
      if (bp.chapterNumber > ch.deathChapter && bp.characterIds.includes(ch.id)) {
        findings.push({
          id: `dead-bp-${ch.id}-${bp.chapterNumber}`,
          severity: 'high',
          kind: 'dead-in-blueprint',
          title: `已故角色「${ch.name}」出现在第 ${bp.chapterNumber} 章蓝图`,
          detail: `档案记录该角色已于第 ${ch.deathChapter} 章死亡，但仍位于第 ${bp.chapterNumber} 章《${bp.title}》出场名单中（若是回忆闪回建议在备注中注明）。`,
          targetStage: 'blueprints',
          chapterNumber: bp.chapterNumber,
        });
      }
    }
  }

  // 2. 伏笔逾期 & 超出计划总章数
  for (const th of book.threads) {
    if (th.status === 'resolved') continue;
    if (th.dueChapter <= currentWriteChapter) {
      findings.push({
        id: `overdue-${th.id}`,
        severity: th.dueChapter < currentWriteChapter ? 'high' : 'medium',
        kind: 'overdue-thread',
        title: `伏笔/线索「${th.title}」已到期或逾期`,
        detail: `埋设于第 ${th.seededChapter} 章，计划第 ${th.dueChapter} 章回收（当前进度第 ${currentWriteChapter} 章），请核实是否回收或顺延。`,
        targetStage: 'threads',
        chapterNumber: th.dueChapter,
      });
    }
    if (book.setup.targetChapters > 0 && th.dueChapter > book.setup.targetChapters) {
      findings.push({
        id: `beyond-${th.id}`,
        severity: 'medium',
        kind: 'thread-beyond-target',
        title: `线索「${th.title}」目标回收章超出全书规划`,
        detail: `计划回收章为第 ${th.dueChapter} 章，已超出作品设定的 ${book.setup.targetChapters} 章上限。`,
        targetStage: 'threads',
      });
    }
  }

  // 3. 故事秘密已过计划揭晓章但仍无任何角色知情且未公开
  for (const sec of book.storySecrets) {
    const knownCount = Object.keys(sec.knownBy).length;
    const isPublic =
      sec.visibility === 'public' ||
      (sec.publiclyKnownFromChapter !== undefined &&
        sec.publiclyKnownFromChapter <= currentWriteChapter);
    if (!isPublic && knownCount === 0 && sec.revealChapter <= currentWriteChapter) {
      findings.push({
        id: `unrevealed-${sec.id}`,
        severity: 'medium',
        kind: 'unrevealed-secret',
        title: `故事秘密「${sec.title}」已到计划揭晓章（第 ${sec.revealChapter} 章）但暂无知情角色`,
        detail: `按防剧透铁律，系统不会自动授予角色知情权。如剧情中已有角色得知该秘密，请在信息差矩阵中手动登记起始知情章。`,
        targetStage: 'setup',
      });
    }
  }

  // 4. 已开写章节缺少对应蓝图或蓝图核心目标/冲突为空
  for (const ch of book.chapters) {
    if (!ch.content.trim()) continue;
    const bp = book.blueprints.find((b) => b.chapterNumber === ch.chapterNumber);
    if (!bp || (!bp.goal.trim() && !bp.conflict.trim())) {
      findings.push({
        id: `empty-bp-${ch.chapterNumber}`,
        severity: 'info',
        kind: 'empty-blueprint',
        title: `第 ${ch.chapterNumber} 章《${ch.title}》缺少蓝图目标与冲突`,
        detail: `该章已有 ${countChineseAndWords(ch.content)} 字正文，但对应蓝图目标与冲突为空，可能削弱 AI 审稿与续写抓手。`,
        targetStage: 'blueprints',
        chapterNumber: ch.chapterNumber,
      });
    }
  }

  // 5. 已消耗/遗失的关键器物再次出现在后续蓝图描述中
  for (const item of book.keyItems ?? []) {
    if (item.status !== 'consumed' && item.status !== 'lost') continue;
    for (const bp of book.blueprints) {
      if (bp.chapterNumber <= item.lastUpdatedChapter) continue;
      const bpText = `${bp.title} ${bp.goal} ${bp.conflict} ${bp.turningPoint} ${bp.notes}`;
      if (item.name.trim() && bpText.includes(item.name.trim())) {
        findings.push({
          id: `item-conflict-${item.id}-${bp.chapterNumber}`,
          severity: 'high',
          kind: 'consumed-item-in-blueprint',
          title: `已${item.status === 'lost' ? '遗失' : '消耗'}的器物「${item.name}」再次出现在第 ${bp.chapterNumber} 章蓝图`,
          detail: `器物台账记录「${item.name}」已于第 ${item.lastUpdatedChapter} 章标记为${item.status === 'lost' ? '已遗失' : '已消耗'}，请核实第 ${bp.chapterNumber} 章是否需先铺垫寻回或调整情节。`,
          targetStage: 'blueprints',
          chapterNumber: bp.chapterNumber,
        });
      }
    }
  }

  // 6. 待确认的定稿不可逆事实
  const unconfirmedFacts = (book.factLedger ?? []).filter((f) => !f.confirmed);
  if (unconfirmedFacts.length > 0) {
    findings.push({
      id: 'unconfirmed-facts-pending',
      severity: 'info',
      kind: 'unconfirmed-facts',
      title: `有 ${unconfirmedFacts.length} 条定稿抽取的事实待确认入账`,
      detail: '确认后才会进入后续章节的「已发生不可逆事实账本」，防止剧情重复触发。',
      targetStage: 'plot-tree',
    });
  }

  // 7. 设定百科（LLM Wiki）跨文档设定矛盾
  const unresolvedWikiConflicts = (book.wiki?.conflicts ?? []).filter((c) => !c.resolved);
  for (const conf of unresolvedWikiConflicts) {
    findings.push({
      id: `wiki-conflict-${conf.id}`,
      severity: 'medium',
      kind: 'wiki-conflict',
      title: `设定百科发现跨资料矛盾：${conf.topic}`,
      detail: `${conf.description}${conf.sourceDocTitles.length > 0 ? `（涉及：${conf.sourceDocTitles.join('、')}）` : ''}`,
      targetStage: 'knowledge',
    });
  }

  const order = { high: 0, medium: 1, info: 2 };
  return findings.sort((a, b) => order[a.severity] - order[b.severity]);
}

/**
 * 导出「作品设定圣经（Story Bible）」Markdown：汇总设定、架构、分卷、角色与时间线、故事秘密及伏笔线索。
 */
export function buildStoryBibleMarkdown(book: BookProject): string {
  const lines: string[] = [];
  const totalWords = book.chapters.reduce((sum, c) => sum + countChineseAndWords(c.content), 0);
  const finalizedCount = book.chapters.filter((c) => c.status === 'finalized').length;

  lines.push(`# 《${book.title}》作品设定圣经（Story Bible）`);
  if (book.subtitle) lines.push(`> ${book.subtitle}`);
  lines.push('');
  lines.push('## 一、作品档案');
  lines.push(`- **题材**：${book.setup.genre || '未设定'}`);
  lines.push(`- **写作语言**：${book.setup.writingLanguage === 'en' ? 'English' : '中文（简体）'}`);
  lines.push(`- **目标规模**：${book.setup.targetChapters} 章 × ${book.setup.wordsPerChapter} 字`);
  lines.push(`- **当前进度**：已建 ${book.chapters.length} 章（定稿 ${finalizedCount} 章），累计 ${totalWords.toLocaleString()} 字`);
  if (book.setup.audience) lines.push(`- **目标读者**：${book.setup.audience}`);
  if (book.setup.logline) lines.push(`\n### 一句话梗概\n${book.setup.logline}`);
  if (book.setup.styleNotes) lines.push(`\n### 叙述视角与文风约束\n${book.setup.styleNotes}`);
  if (book.setup.mustAppearRules) lines.push(`\n### 章节必现规则\n${book.setup.mustAppearRules}`);

  lines.push('\n## 二、故事架构');
  lines.push(`### 故事前提\n${book.architecture.premise || '（暂未填写）'}`);
  lines.push(`\n### 世界观设定\n${book.architecture.worldview || '（暂未填写）'}`);
  lines.push(`\n### 主线大纲\n${book.architecture.outline || '（暂未填写）'}`);

  if (book.volumes && book.volumes.length > 0) {
    lines.push('\n## 三、分卷规划');
    for (const v of [...book.volumes].sort((a, b) => a.startChapter - b.startChapter)) {
      lines.push(`- **${v.title}**（第 ${v.startChapter}–${v.endChapter} 章）${v.summary ? `：${v.summary}` : ''}`);
    }
  }

  lines.push('\n## 四、角色档案与时间线');
  if (book.characters.length === 0) {
    lines.push('（暂无角色记录）');
  } else {
    for (const c of book.characters) {
      const statusTag = c.alive ? '存活' : `已故（第 ${c.deathChapter ?? '?'} 章）`;
      lines.push(`\n### ${c.name} · ${c.role}（${statusTag}）`);
      if (c.aliases.length > 0) lines.push(`- **别名**：${c.aliases.join(' / ')}`);
      if (c.summary) lines.push(`- **简介**：${c.summary}`);
      if (c.traits) lines.push(`- **特征**：${c.traits}`);
      if (c.background) lines.push(`- **背景**：${c.background}`);
      if (c.relations.length > 0) {
        lines.push(
          `- **主要关系**：${c.relations.map((r) => `与 ${r.targetName}「${r.label}」（第 ${r.effectiveChapter} 章起）`).join('；')}`,
        );
      }
      if (c.timeline.length > 0) {
        lines.push('- **状态时间线**：');
        for (const t of [...c.timeline].sort((a, b) => a.effectiveChapter - b.effectiveChapter)) {
          lines.push(
            `  - 第 ${t.effectiveChapter} 章：位置=${t.location || '未记录'}｜身体=${t.physicalState || '平稳'}｜心理=${t.mentalState || '—'}｜${t.summary}`,
          );
        }
      }
    }
  }

  lines.push('\n## 五、故事秘密与视角知情边界（作者视图）');
  if (book.storySecrets.length === 0) {
    lines.push('（暂无故事秘密）');
  } else {
    for (const sec of book.storySecrets) {
      const knownList = Object.entries(sec.knownBy).map(([cid, ch]) => {
        const name = book.characters.find((c) => c.id === cid)?.name ?? cid;
        return `${name}（第${ch}章起）`;
      });
      lines.push(`\n### ${sec.title}`);
      lines.push(`- **真相**：${sec.fact}`);
      lines.push(`- **可见性**：${sec.visibility === 'public' ? '公开' : '受限隔离'}｜计划揭晓：第 ${sec.revealChapter} 章`);
      lines.push(`- **知情名单**：${knownList.length > 0 ? knownList.join('、') : '暂无人知情'}`);
    }
  }

  lines.push('\n## 六、剧情与伏笔线索');
  if (book.threads.length === 0) {
    lines.push('（暂无伏笔线索）');
  } else {
    for (const th of book.threads) {
      const st = th.status === 'resolved' ? `已于第 ${th.resolvedChapter ?? th.dueChapter} 章回收` : '未回收';
      lines.push(
        `- **[${th.kind}] ${th.title}**（第 ${th.seededChapter}→${th.dueChapter} 章 · ${st}${th.scheduleKind === 'later' ? ' · 远期暗线' : ''}）：${th.description || '无说明'}${th.authorIntent ? `（导演意图：${th.authorIntent}）` : ''}`,
      );
    }
  }

  const confirmedFacts = (book.factLedger ?? []).filter((f) => f.confirmed);
  if (confirmedFacts.length > 0) {
    lines.push('\n## 七、已确认不可逆事实账本');
    for (const f of [...confirmedFacts].sort((a, b) => a.chapterNumber - b.chapterNumber)) {
      lines.push(`- **第 ${f.chapterNumber} 章** [${f.category}]：${f.text}`);
    }
  }

  if (book.keyItems && book.keyItems.length > 0) {
    lines.push('\n## 八、关键器物与资源流向');
    for (const k of book.keyItems) {
      lines.push(
        `- **${k.name}**（状态：${k.status}${k.holderName ? `｜持有人：${k.holderName}` : ''}｜始见第 ${k.introducedChapter} 章）：${k.summary || '—'}`,
      );
    }
  }

  const confirmedWiki = (book.wiki?.entries ?? []).filter((e) => e.confirmed);
  if (confirmedWiki.length > 0) {
    lines.push('\n## 九、设定百科（LLM Wiki）');
    for (const w of confirmedWiki) {
      lines.push(`\n### ${w.title}${w.aliases && w.aliases.length > 0 ? `（${w.aliases.join('、')}）` : ''}`);
      lines.push(`> ${w.summary}`);
      lines.push(w.content);
    }
  }

  lines.push('\n## 章节蓝图索引');
  if (book.blueprints.length === 0) {
    lines.push('（暂无章节蓝图）');
  } else {
    for (const bp of [...book.blueprints].sort((a, b) => a.chapterNumber - b.chapterNumber)) {
      lines.push(
        `- **第 ${bp.chapterNumber} 章 · ${bp.title}**${bp.locked ? ' [已锁定]' : ''}：目标=${bp.goal || '—'}｜冲突=${bp.conflict || '—'}｜钩子=${bp.hook || '—'}`,
      );
    }
  }

  return lines.join('\n');
}

/**
 * 将作者勾选的「全书体检待办项」合并打包为结构化任务提示，交由 AI 写作助手批量查阅并生成可执行操作。
 */
export function buildBatchHealthTodoPrompt(
  book: BookProject,
  selectedFindings: BookHealthFinding[],
): string {
  if (selectedFindings.length === 0) return '';
  const severityLabel = (s: BookHealthFinding['severity']) =>
    s === 'high' ? '高优先' : s === 'medium' ? '提醒' : '建议';

  const itemsText = selectedFindings
    .map((f, idx) => {
      const chHint = f.chapterNumber ? `（第 ${f.chapterNumber} 章）` : '';
      return `${idx + 1}. [${severityLabel(f.severity)}] ${f.title}${chHint}\n   说明：${f.detail}`;
    })
    .join('\n');

  const kinds = new Set(selectedFindings.map((f) => f.kind));
  const hints: string[] = [];
  if (kinds.has('empty-blueprint')) {
    hints.push(
      '对于「缺少蓝图目标与冲突」的章节：请先调用 `read_chapter` 阅读对应章节已有正文，再依据实际已写内容调用 `upsert_blueprint` 补齐该章的 title、goal、conflict、turningPoint 与 hook（不要编造与正文不符的情节）。',
    );
  }
  if (kinds.has('dead-in-blueprint')) {
    hints.push(
      '对于「已死亡角色出现在后续蓝图」：请核查蓝图并用 `upsert_blueprint` 调整出场安排或明确标明回忆/提及，严禁复活已故角色。',
    );
  }
  if (kinds.has('overdue-thread') || kinds.has('thread-beyond-target')) {
    hints.push(
      '对于伏笔逾期或超界：请结合进度评估是否应回收、顺延到期章或更新说明，并通过 `update_thread` 执行调整。',
    );
  }
  if (kinds.has('unrevealed-secret')) {
    hints.push(
      '对于故事秘密知情名单为空：请先核对前文确认实际知情角色与起始章，仅在正文已有明确依据时调用 `update_story_secret` 登记，否则给出建议供我拍板。',
    );
  }
  if (kinds.has('consumed-item-in-blueprint') || kinds.has('wiki-conflict')) {
    hints.push(
      '对于器物冲突或设定百科矛盾：请查阅相关资料与蓝图后，给出具体修正方案或通过工作台操作完成修订。',
    );
  }

  return [
    `请帮我批量办理《${book.title}》以下 ${selectedFindings.length} 项全书体检待办：`,
    '',
    itemsText,
    '',
    '办理要求：',
    ...hints.map((h) => `- ${h}`),
    '- 请尽量在一次回复中通过 `inkwell-action` 合并输出所有可执行的工作台修改（如需我决策取舍的事项，请用建议选项列出）；严禁修改已定稿正文。',
  ].join('\n');
}
