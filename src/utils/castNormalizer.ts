import { CharacterProfile } from '../types/novel';
import { uid } from './format';

export interface CastExtractionResult {
  characters: CharacterProfile[];
  mergedAliasCount: number;
}

const COMMON_SURNAMES = new Set(
  '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳鲍史唐费廉岑薛雷贺倪汤滕殷罗毕郝邬安常乐于时傅皮卞齐康伍余元卜顾孟平黄和穆萧尹姚邵湛汪祁毛禹狄米贝明臧计伏成戴谈宋茅庞熊纪舒屈项祝董梁杜阮蓝闵席季麻强贾路娄危江童颜郭梅盛林刁钟徐邱骆高夏蔡田樊胡凌霍虞万支柯昝管卢莫经房裘缪干解应宗丁宣贲邓郁单杭洪包诸左石崔吉钮龚程嵇邢滑裴陆荣翁荀羊於惠甄曲家封芮羿储靳汲邴糜松井段富巫乌焦巴弓牧隗山谷车侯宓蓬全郗班仰秋仲伊宫宁仇栾暴甘钭厉戎祖武符刘景詹束龙叶幸司韶郜黎蓟薄印宿白怀蒲邰从鄂索咸籍赖卓蔺屠蒙池乔阴郁胥能苍双闻莘党翟谭贡劳逄姬申扶堵冉宰郦雍郤璩桑桂濮牛寿通边扈燕冀郏浦尚农温别庄晏柴瞿阎充慕连茹习宦艾鱼容向古易慎戈廖庾终暨居衡步都耿满弘匡国文寇广禄阙东欧殳沃利蔚越夔隆师巩厍聂晁勾敖融冷訾辛阚那简饶空曾毋沙乜养鞠须丰巢关蒯相查后荆红游竺权逯盖益桓公'.split(
    '',
  ),
);

const STOP_NAMES = new Set([
  '但是', '因为', '所以', '如果', '已经', '时候', '什么', '没有', '自己', '这个', '那个',
  '一个', '可以', '知道', '突然', '只是', '这里', '那里', '现在', '当年', '后来', '不过',
  '虽然', '还是', '不是', '就是', '其实', '而且', '或者', '然后', '于是', '接着', '正在',
  '可能', '应该', '必须', '一定', '当然', '原本', '本来', '几乎', '完全', '实在', '果然',
  '居然', '竟然', '依然', '仍然', '仿佛', '好像', '似乎', '声音', '眼睛', '目光', '脸色',
  '时间', '地方', '东西', '事情', '问题', '大家', '众人', '男人', '女人', '老人', '少年',
]);

const HONORIFIC_SUFFIXES = ['小姐', '先生', '夫人', '大人', '老爷', '少爷', '姑娘', '师傅', '师父', '警官', '医生', '教授', '校长', '站长', '姐', '哥', '叔', '姨', '伯', '公', '婆'];
const HONORIFIC_PREFIXES = ['老', '小', '阿'];

/**
 * 全书角色提取与别名归一化（ADR-0066）：
 * 先通览全部章节（而非只截开篇），提取高频人名与称呼，
 * 自动将同姓衍生称呼（如「沈青」与「沈小姐」「沈姐」，「陈某」与「老陈」）归并到主角色卡的 aliases，
 * 避免同一人被拆成多张重复角色卡。
 */
export function extractAndNormalizeCast(
  chapters: Array<{ chapterNumber: number; title: string; content: string }>,
): CastExtractionResult {
  const counts = new Map<string, { count: number; firstChapter: number; lastChapter: number }>();

  const recordMention = (token: string, chapterNumber: number) => {
    const clean = token.trim();
    if (clean.length < 2 || clean.length > 4 || STOP_NAMES.has(clean)) return;
    const prev = counts.get(clean);
    if (prev) {
      prev.count += 1;
      prev.lastChapter = Math.max(prev.lastChapter, chapterNumber);
    } else {
      counts.set(clean, { count: 1, firstChapter: chapterNumber, lastChapter: chapterNumber });
    }
  };

  // 1. 提取带称呼的词（如 老陈、阿木、周姨、沈小姐）与常见 2–3 字人名（后接动作/对话动词）
  const suffixGroup = HONORIFIC_SUFFIXES.join('|');
  const titleRe = new RegExp(`([\\u4e00-\\u9fff](?:${suffixGroup})|[老小阿][\\u4e00-\\u9fff])`, 'g');
  const speechNameRe =
    /([\u4e00-\u9fff]{2,3})(?=说|道|问|笑|看|望|听|想|走|站|坐|抬|低|点|摇|皱|盯|递|接|把|将|没有|忽然|缓缓|轻轻|连忙|冷冷|轻声)/g;

  for (const ch of chapters) {
    for (const m of ch.content.matchAll(titleRe)) {
      const tok = m[1];
      const first = tok[0];
      const second = tok[1];
      if (HONORIFIC_PREFIXES.includes(first) || COMMON_SURNAMES.has(first) || COMMON_SURNAMES.has(second)) {
        recordMention(tok, ch.chapterNumber);
      }
    }
    for (const m of ch.content.matchAll(speechNameRe)) {
      const tok = m[1];
      if (COMMON_SURNAMES.has(tok[0]) && !STOP_NAMES.has(tok)) {
        recordMention(tok, ch.chapterNumber);
      }
    }
  }

  // 过滤低频噪音（至少出现 2 次，或单章短文时取前若干）
  const minCount = chapters.length >= 2 ? 2 : 1;
  const candidates = [...counts.entries()]
    .filter(([, meta]) => meta.count >= minCount)
    .sort((a, b) => b[1].count - a[1].count);

  const isHonorificForm = (name: string): boolean =>
    HONORIFIC_PREFIXES.some((p) => name.startsWith(p) && name.length === 2) ||
    HONORIFIC_SUFFIXES.some((s) => name.endsWith(s) && name.length >= 2);

  // 先选出正式姓名作为主名候选
  const primaryNames = candidates.filter(([n]) => !isHonorificForm(n));
  const honorificNames = candidates.filter(([n]) => isHonorificForm(n));

  const clusters: Array<{
    name: string;
    aliases: string[];
    count: number;
    firstChapter: number;
    lastChapter: number;
  }> = primaryNames.slice(0, 14).map(([name, meta]) => ({
    name,
    aliases: [],
    count: meta.count,
    firstChapter: meta.firstChapter,
    lastChapter: meta.lastChapter,
  }));

  let mergedAliasCount = 0;

  // 将称呼归并到唯一匹配的同姓主名；若无匹配或同姓多人，则保留为独立称呼角色
  for (const [hon, meta] of honorificNames) {
    let surname = '';
    if (HONORIFIC_PREFIXES.some((p) => hon.startsWith(p)) && hon.length === 2) {
      surname = hon[1];
    } else if (HONORIFIC_SUFFIXES.some((s) => hon.endsWith(s))) {
      surname = hon[0];
    }

    const matching = surname ? clusters.filter((c) => c.name.startsWith(surname)) : [];
    if (matching.length === 1) {
      const target = matching[0];
      if (!target.aliases.includes(hon) && target.name !== hon) {
        target.aliases.push(hon);
        target.count += meta.count;
        target.firstChapter = Math.min(target.firstChapter, meta.firstChapter);
        target.lastChapter = Math.max(target.lastChapter, meta.lastChapter);
        mergedAliasCount += 1;
      }
    } else if (clusters.length < 16 && meta.count >= minCount) {
      clusters.push({
        name: hon,
        aliases: [],
        count: meta.count,
        firstChapter: meta.firstChapter,
        lastChapter: meta.lastChapter,
      });
    }
  }

  clusters.sort((a, b) => b.count - a.count);

  const characters: CharacterProfile[] = clusters.slice(0, 12).map((cl, idx) => ({
    id: uid('char'),
    name: cl.name,
    role: idx === 0 ? '主角' : idx <= 3 ? '核心配角' : '功能角色',
    aliases: cl.aliases,
    summary: `全书提取（第 ${cl.firstChapter}–${cl.lastChapter} 章共提及 ${cl.count} 次${
      cl.aliases.length ? `，已归并别名：${cl.aliases.join('、')}` : ''
    }）。`,
    traits: '',
    background: '',
    alive: true,
    timeline: [
      {
        id: uid('tl'),
        effectiveChapter: cl.firstChapter,
        location: '',
        physicalState: '正常',
        mentalState: '',
        summary: `首次登场于第 ${cl.firstChapter} 章（导入全书归并）。`,
        source: 'derived',
      },
    ],
    relations: [],
  }));

  return { characters, mergedAliasCount };
}

/**
 * 定点重命名角色主名（ADR-0066）：
 * - 仅调整旧主名与新主名，绝不连带清空或覆盖已有次要别名；
 * - 若新主名原本在 aliases 中，则自动去重移为主名。
 */
export function renameCharacterPreservingAliases(
  character: CharacterProfile,
  nextNameRaw: string,
): CharacterProfile {
  const nextName = nextNameRaw.trim();
  if (!nextName || nextName === character.name) {
    return character;
  }
  const preservedAliases = character.aliases
    .map((a) => a.trim())
    .filter((a) => a.length > 0 && a !== nextName && a !== character.name);
  return {
    ...character,
    name: nextName,
    aliases: Array.from(new Set(preservedAliases)),
  };
}
