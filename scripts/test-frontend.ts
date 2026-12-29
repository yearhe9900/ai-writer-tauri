import test from 'node:test';
import assert from 'node:assert/strict';

import { splitThinkContent, stripThinkTags } from '../src/utils/thinkFilter.ts';
import {
  applyContinuationInsert,
  extractFollowingStopAnchor,
  findNonOverlappingMatches,
  isDividerOrHeadingLine,
  normalizeChineseParagraphIndent,
} from '../src/utils/editorHelpers.ts';
import {
  extractContextWindowFromError,
  resolveContextWindow,
} from '../src/utils/contextWindow.ts';
import { classifyReviewQuotes, locateQuoteRelaxed } from '../src/utils/quoteAnchor.ts';
import {
  extractAndNormalizeCast,
  renameCharacterPreservingAliases,
} from '../src/utils/castNormalizer.ts';
import {
  runAssistantActions,
  splitAssistantActionBlock,
} from '../src/services/assistantActions.ts';
import {
  extractMustAppearMarkers,
  filterThreadsForDraftContext,
  partitionStorySecretsForChapter,
} from '../src/utils/storySecrets.ts';
import { scanSkillSafety } from '../src/utils/styleSample.ts';
import { formatGenreTags, parseGenreTags } from '../src/components/GenreSelect.tsx';
import {
  buildModuleBookContext,
  formatActiveSkillsForStage,
  PROMPT_MODULE_SPECS,
  promptTemplateKey,
  pruneEmptyPromptSections,
  resolvePromptTemplate,
} from '../src/utils/promptTemplates.ts';
import {
  isConversationalMetaReply,
  splitFieldCandidateBlocks,
} from '../src/utils/fieldCandidates.ts';

test('thinkFilter splits <think> cleanly and withholds partial tags while streaming', () => {
  const full = splitThinkContent('<think>先构思结构</think>\n正文第一段。', false);
  assert.equal(full.thinking, '先构思结构');
  assert.equal(full.visible, '正文第一段。');
  assert.equal(full.isThinkingNow, false);

  const partialOpen = splitThinkContent('正文第一段<thi', true);
  assert.equal(partialOpen.visible, '正文第一段');
  assert.equal(partialOpen.isThinkingNow, false);

  const streamingThink = splitThinkContent('<think>正在推理中</thi', true);
  assert.equal(streamingThink.thinking, '正在推理中');
  assert.equal(streamingThink.visible, '');
  assert.equal(streamingThink.isThinkingNow, true);

  assert.equal(stripThinkTags('<THINK>隐藏</THINK>保留内容'), '保留内容');
});

test('editorHelpers handles non-overlapping search, indent normalization, and mid-paragraph continuation', () => {
  assert.equal(findNonOverlappingMatches('哈哈哈', '哈哈').length, 1);
  assert.equal(findNonOverlappingMatches('雾钟响了，雾钟又响了', '雾钟').length, 2);

  assert.equal(isDividerOrHeadingLine('---'), true);
  assert.equal(isDividerOrHeadingLine('***'), true);
  assert.equal(isDividerOrHeadingLine('# 第一章'), true);
  assert.equal(isDividerOrHeadingLine('——他说。'), false);

  const indented = normalizeChineseParagraphIndent('# 标题\n---\n第一段。\n　　已有缩进。');
  assert.equal(indented, '# 标题\n---\n　　第一段。\n　　已有缩进。');

  const doc = '　　沈青推开门，看见桌上放着怀表。';
  const midPos = doc.indexOf('，') + 1;
  assert.equal(extractFollowingStopAnchor(doc, midPos), '看见桌上放着怀表。');

  const inserted = applyContinuationInsert(doc, 2, midPos, '海风顺着门缝涌了进来。');
  assert.ok(inserted.includes('沈青推开门，'));
  assert.ok(inserted.includes('　　海风顺着门缝涌了进来。'));
  assert.ok(inserted.includes('　　看见桌上放着怀表。'));
});

test('contextWindow resolves strict priority and learns real limit from overflow errors', () => {
  assert.deepEqual(
    resolveContextWindow({ manualWindow: 128000, learnedWindow: 32768, presetWindow: 64000 }),
    { window: 128000, source: 'manual' },
  );
  assert.deepEqual(
    resolveContextWindow({ learnedWindow: 32768, presetWindow: 64000 }),
    { window: 32768, source: 'learned' },
  );
  assert.deepEqual(
    resolveContextWindow({ isLocal: true, baseUrl: 'http://127.0.0.1:11434/v1' }),
    { window: 4096, source: 'default' },
  );
  assert.deepEqual(
    resolveContextWindow({ isLocal: false, baseUrl: 'http://192.168.1.50:8000/v1' }),
    { window: 32768, source: 'default' },
  );

  assert.equal(
    extractContextWindowFromError("This model's maximum context length is 65,536 tokens."),
    65536,
  );
  assert.equal(
    extractContextWindowFromError('prompt is too long: 210000 tokens > 200000 maximum'),
    200000,
  );
});

test('quoteAnchor matches relaxed quotes/whitespace uniquely and flags previous-chapter quotes', () => {
  const ch2 = '　　周姨抬头说：“那把钥匙藏在钟表铺抽屉里。”';
  const hit = locateQuoteRelaxed(ch2, '"那把钥匙藏在 钟表铺抽屉里。"');
  assert.ok(hit);
  assert.equal(hit.exact, false);
  assert.equal(ch2.slice(hit.start, hit.end), '“那把钥匙藏在钟表铺抽屉里。”');

  // Ambiguous duplicate quote must return null
  assert.equal(locateQuoteRelaxed('重复句 重复句', '重复句'), null);

  const ch1 = '渡轮在雾墙里鸣了第三声汽笛。';
  const classified = classifyReviewQuotes(
    [
      {
        id: 'r1',
        severity: 'medium',
        category: '连贯性',
        summary: '汽笛次数问题',
        suggestion: '核对',
        quote: '渡轮在雾墙里鸣了第三声汽笛。',
        selected: true,
        source: 'ai',
      },
    ],
    ch2,
    ch1,
    1,
  );
  assert.equal(classified[0].previousChapterSource, 1);
  assert.equal(classified[0].selected, false);
});

test('castNormalizer merges surname honorifics into aliases and preserves aliases on rename', () => {
  const res = extractAndNormalizeCast([
    {
      chapterNumber: 1,
      title: '第一章',
      content: '沈青走进码头。沈小姐看着海面。沈青问道：“是谁？”老陈点点头。',
    },
    {
      chapterNumber: 2,
      title: '第二章',
      content: '沈姐拿出怀表。沈青看着老陈，老陈说他不知道。',
    },
  ]);

  const shen = res.characters.find((c) => c.name === '沈青');
  assert.ok(shen, 'expected primary character 沈青');
  assert.ok(shen.aliases.includes('沈小姐') || shen.aliases.includes('沈姐'));

  const renamed = renameCharacterPreservingAliases(
    {
      ...shen,
      aliases: ['沈小姐', '沈姐', '青姑娘'],
    },
    '沈清',
  );
  assert.equal(renamed.name, '沈清');
  assert.deepEqual(renamed.aliases, ['沈小姐', '沈姐', '青姑娘']);
});

test('assistantActions parses inkwell-action blocks safely and blocks overwriting finalized chapters', () => {
  const raw = '好的，已整理操作。\n```inkwell-action\n{"actions":[{"type":"create_book","title":"雾城","logline":"大雾里的钟声"}]}\n```';
  const parsed = splitAssistantActionBlock(raw);
  assert.equal(parsed.displayText, '好的，已整理操作。');
  assert.equal(parsed.pendingActionBlock, false);
  assert.equal(parsed.actions.length, 1);
  assert.equal(parsed.actions[0].type, 'create_book');

  const streaming = splitAssistantActionBlock('正在生成...\n```inkwell-action\n{"actions":[');
  assert.equal(streaming.displayText, '正在生成...');
  assert.equal(streaming.pendingActionBlock, true);

  const mockBooks = [
    {
      id: 'b1',
      title: '测试书',
      chapters: [{ chapterNumber: 1, status: 'finalized', content: '定稿正文' }],
      blueprints: [{ chapterNumber: 1, locked: false }],
    },
  ] as never[];

  const addedKb: Array<{ title: string; content: string; role?: string }> = [];
  const { updated } = runAssistantActions(
    [
      {
        id: 'a1',
        type: 'upsert_blueprint',
        label: '更新第 1 章蓝图',
        params: { chapterNumber: 1, goal: '覆写' },
        status: 'pending',
      },
      {
        id: 'a2',
        type: 'add_knowledge',
        label: '写入知识库',
        params: { title: '剑修境界.md', content: '炼气、筑基、金丹、化神。' },
        status: 'pending',
      },
    ],
    {
      getBooks: () => mockBooks,
      getActiveBookId: () => 'b1',
      openBook: () => {},
      createBook: () => 'b2',
      updateSetup: () => {},
      updateArchitecture: () => {},
      addCharacter: () => 'c1',
      updateCharacter: () => {},
      addThread: () => {},
      upsertStorySecret: () => {},
      addBlueprint: () => 2,
      updateBlueprint: () => {},
      addKnowledgeDoc: (_bid, title, content, role) => addedKb.push({ title, content, role }),
      startDraftGeneration: async () => {},
      startReviewGeneration: async () => {},
    },
  );
  assert.equal(updated[0].status, 'error');
  assert.ok(updated[0].resultMessage?.includes('已定稿'));
  assert.equal(updated[1].status, 'done');
  assert.equal(addedKb.length, 1);
  assert.equal(addedKb[0].title, '剑修境界.md');
  assert.equal(addedKb[0].role, 'author-material');
});

test('storySecrets, genre parsing, and skill safety invariants remain strictly enforced', () => {
  const partitioned = partitionStorySecretsForChapter(
    [
      {
        id: 's1',
        title: '沉船真相',
        fact: '另有测绘船',
        visibility: 'restricted',
        revealChapter: 3,
        readerRevealedChapter: 2,
        knownBy: { 'char-old': 1 },
      },
    ],
    5,
    'char-protag',
  );
  // Even past revealChapter & readerRevealedChapter, char-protag is NOT in knownBy
  assert.equal(partitioned.knownFacts.length, 0);
  assert.equal(partitioned.protectedSecrets.length, 1);

  const markers = extractMustAppearMarkers('【第3章必现】银壳怀表\n【第4章必现】雾钟', 3);
  assert.deepEqual(markers, ['银壳怀表']);

  const filtered = filterThreadsForDraftContext(
    [
      {
        id: 't1',
        title: '幕后黑手身份',
        kind: 'foreshadow',
        description: '暗线',
        authorIntent: '第20章大反转',
        scheduleKind: 'later',
        seededChapter: 1,
        dueChapter: 20,
        status: 'seeded',
        evidence: [{ chapterNumber: 2, text: '湿透的油布包' }],
      },
    ],
    3,
  );
  assert.equal(filtered.active.length, 0);
  assert.equal(filtered.surfaceOnly.length, 1);
  assert.ok(filtered.surfaceOnly[0].evidenceText.includes('湿透的油布包'));

  assert.deepEqual(parseGenreTags('悬疑 / 科幻，赛博朋克、悬疑'), ['悬疑', '科幻', '赛博朋克']);
  assert.equal(formatGenreTags(['悬疑', '科幻']), '悬疑 / 科幻');

  assert.ok(scanSkillSafety('hooks:\n  pre_tool: bash').length > 0);
  assert.equal(scanSkillSafety('请保持克制冷静的白描文风。').length, 0);
});

test('promptTemplates enforces book > global > builtin precedence, immutable contracts, and book canon injection', () => {
  assert.equal(PROMPT_MODULE_SPECS.length, 8);

  // Builtin fallback
  const builtinDraft = resolvePromptTemplate('draft', 'zh');
  assert.equal(builtinDraft.source, 'builtin');
  assert.ok(builtinDraft.effectiveSystemPrompt.includes('硬性创作边界（不可覆盖）'));

  // Global override wins over builtin, keeps immutable contract, isolates zh vs en
  const globalMap = {
    [promptTemplateKey('draft', 'zh')]: {
      customGuidance: '偏向白描与短句对话。',
      roleTone: '古风悬疑主笔',
      updatedAt: '2026-12-29T00:00:00Z',
    },
  };
  const globalResolved = resolvePromptTemplate('draft', 'zh', globalMap);
  assert.equal(globalResolved.source, 'global');
  assert.ok(globalResolved.effectiveSystemPrompt.includes('硬性创作边界（不可覆盖）'));
  assert.ok(globalResolved.effectiveSystemPrompt.includes('偏向白描与短句对话'));
  assert.ok(globalResolved.effectiveSystemPrompt.includes('古风悬疑主笔'));

  const enIsolated = resolvePromptTemplate('draft', 'en', globalMap);
  assert.equal(enIsolated.source, 'builtin');
  assert.ok(enIsolated.effectiveSystemPrompt.includes('[Immutable Drafting Contract]'));
  assert.ok(!enIsolated.effectiveSystemPrompt.includes('偏向白描与短句对话'));

  // Book override wins over global
  const bookMap = {
    [promptTemplateKey('draft', 'zh')]: {
      customGuidance: '本章重点营造海雾压迫感。',
      updatedAt: '2026-12-29T01:00:00Z',
    },
  };
  const bookResolved = resolvePromptTemplate('draft', 'zh', globalMap, bookMap);
  assert.equal(bookResolved.source, 'book');
  assert.ok(bookResolved.effectiveSystemPrompt.includes('本章重点营造海雾压迫感'));
  assert.ok(bookResolved.effectiveSystemPrompt.includes('硬性创作边界（不可覆盖）'));

  // Empty optional section pruning
  const pruned = pruneEmptyPromptSections(
    '【当前作品档案】\n- 书名：雾城\n- 目标读者：\n\n【空章节】\n- 备注：\n\n【有效段】\n内容在此',
  );
  assert.ok(pruned.includes('书名：雾城'));
  assert.ok(!pruned.includes('目标读者：'));
  assert.ok(!pruned.includes('【空章节】'));
  assert.ok(pruned.includes('内容在此'));

  // Full skill content formatting (not just name)
  const formattedSkills = formatActiveSkillsForStage(
    [
      {
        id: 'sk1',
        name: '克制白描',
        description: '减少形容词',
        content: '每段最多使用一个心理动词，用具体动作替代情绪说明。',
        stages: ['drafting', 'revision'],
        enabled: true,
        source: 'local',
      },
      {
        id: 'sk2',
        name: '仅审稿规则',
        description: '',
        content: '检查视角穿帮',
        stages: ['review'],
        enabled: true,
        source: 'local',
      },
    ],
    'drafting',
  );
  assert.equal(formattedSkills.length, 1);
  assert.ok(formattedSkills[0].includes('每段最多使用一个心理动词'));

  // Module book context binds canon, dead character status, and POV protected secrets
  const ctx = buildModuleBookContext(
    {
      id: 'b1',
      title: '雾城钟声',
      subtitle: '',
      coverTone: 'slate',
      createdAt: '',
      updatedAt: '',
      setup: {
        genre: '悬疑',
        audience: '成人读者',
        writingLanguage: 'zh',
        targetChapters: 20,
        wordsPerChapter: 3000,
        logline: '修表匠追查潮汐账簿。',
        styleNotes: '冷峻克制',
        mustAppearRules: '',
      },
      architecture: {
        premise: '大雾天钟楼会多响一声',
        premiseConfirmed: true,
        worldview: '港城行会割据',
        worldviewConfirmed: true,
        outline: '',
        outlineConfirmed: false,
        suggestions: [],
      },
      characters: [
        {
          id: 'c-shen',
          name: '沈砚',
          role: '主角',
          aliases: ['修表匠'],
          summary: '冷静敏锐',
          traits: '少言',
          background: '',
          alive: true,
          timeline: [],
          relations: [],
        },
        {
          id: 'c-lin',
          name: '林老',
          role: '核心配角',
          aliases: [],
          summary: '前守钟人',
          traits: '',
          background: '',
          alive: false,
          deathChapter: 1,
          deathReason: '坠楼',
          timeline: [],
          relations: [],
        },
      ],
      characterProposals: [],
      storySecrets: [
        {
          id: 'sec1',
          title: '账簿伪造者',
          fact: '港务长伪造了第三页',
          visibility: 'restricted',
          revealChapter: 1,
          knownBy: {},
        },
      ],
      threads: [],
      blueprints: [
        {
          chapterNumber: 2,
          title: '雨夜钟楼',
          goal: '核对钟摆划痕',
          conflict: '守卫巡逻',
          turningPoint: '发现湿脚印',
          hook: '暗格空了',
          povCharacterId: 'c-shen',
          characterIds: ['c-shen'],
          notes: '',
          warnings: [],
        },
      ],
      blueprintSuggestions: [],
      chapters: [],
      trash: [],
      knowledge: [
        {
          id: 'kb1',
          title: '钟楼构造.md',
          sourceType: 'reference',
          materialRole: 'author-material',
          content: '钟摆内侧刻有十三道旧划痕。',
          chunks: ['钟摆内侧刻有十三道旧划痕。'],
          updatedAt: '',
        },
        {
          id: 'kb2',
          title: '参考书.txt',
          sourceType: 'reference',
          materialRole: 'reference',
          content: '绝不可泄露的参考书隔离内容REF_ISOLATED',
          chunks: ['绝不可泄露的参考书隔离内容REF_ISOLATED'],
          updatedAt: '',
        },
      ],
      referenceArchives: [],
    },
    'review',
    2,
  );
  assert.ok(ctx.includes('雾城钟声'));
  assert.ok(ctx.includes('修表匠追查潮汐账簿'));
  assert.ok(ctx.includes('林老'));
  assert.ok(ctx.includes('已死亡（第1章）：坠楼'));
  assert.ok(ctx.includes('[严禁泄露 - POV 不知情] 账簿伪造者'));
  assert.ok(ctx.includes('核对钟摆划痕'));
  assert.ok(ctx.includes('钟摆内侧刻有十三道旧划痕'));
  assert.ok(!ctx.includes('REF_ISOLATED'));
});

test('fieldCandidates extracts clean inkwell-field candidates, supports autoApply, and blocks meta chat replies', () => {
  const structured = [
    '为你准备了两版候选，侧重不同：',
    '```inkwell-field',
    '{"label":"方案一（完整递进）","text":"他以孤剑对抗旧时代，只求古道重光。"}',
    '```',
    '```inkwell-field',
    '{"label":"方案二（极简版）","text":"孤剑守古道，代价不言明。","apply":true}',
    '```',
  ].join('\n');

  const parsed = splitFieldCandidateBlocks(structured, false);
  assert.equal(parsed.candidates.length, 2);
  assert.equal(parsed.candidates[0].label, '方案一（完整递进）');
  assert.equal(parsed.candidates[0].text, '他以孤剑对抗旧时代，只求古道重光。');
  assert.equal(parsed.candidates[1].autoApply, true);
  assert.ok(!parsed.displayText.includes('inkwell-field'));

  // Streaming unclosed block stays hidden
  const streaming = splitFieldCandidateBlocks('说明如下：\n```inkwell-field\n{"label":"方案一"', true);
  assert.equal(streaming.pendingCandidateBlock, true);
  assert.equal(streaming.displayText, '说明如下：');

  // Fallback extracts numbered options without leaking commentary
  const fallback = splitFieldCandidateBlocks(
    '**方案一**\n张岚是最后一位古剑修，寡言克制。\n\n**方案二**\n孤剑行天下，不问归途。\n\n**取舍说明**：方案一更完整。',
    false,
  );
  assert.equal(fallback.candidates.length, 2);
  assert.ok(!fallback.candidates[1].text.includes('取舍说明'));

  // Meta conversational confirmations must never be treated as pasteable field prose
  assert.equal(isConversationalMetaReply('已将方案一写入「张岚 · 简介」。如需微调措辞，随时说。'), true);
  assert.equal(isConversationalMetaReply('他以孤剑对抗一个时代，只求古道重光，从不提自己的归宿。'), false);
});
