/**
 * Skill Guandan — 18 skill groups catalog (Chinese short names).
 * Each group has 1–2 skills with type, uses, and mechanic keys.
 */

/** @typedef {'passive'|'active'} SkillType */

/**
 * @typedef {object} SkillDef
 * @property {string} id
 * @property {string} name
 * @property {string} text
 * @property {SkillType} type
 * @property {number|null} uses  null = unlimited
 * @property {string} key  mechanic key for engine
 * @property {string} [icon] short glyph / label for circular icon
 * @property {string} [hue] css hue hint
 */

/**
 * @typedef {object} GroupDef
 * @property {string} id
 * @property {string} name
 * @property {SkillDef[]} skills
 */

/** @type {GroupDef[]} */
export const SKILL_GROUPS = [
  {
    id: 'G01',
    name: '蓄势印牌',
    skills: [
      {
        id: 'G01a',
        name: '蓄势',
        text: '跟牌选择「过」时获得 1 点（本局最多 5 点）。',
        type: 'passive',
        uses: 5,
        key: 'pass_point',
        icon: '蓄',
        hue: '38',
      },
      {
        id: 'G01b',
        name: '印牌',
        text: '消耗点数生成小王(2)/大王(3)/逢人配(4)。每局限 1 次。',
        type: 'active',
        uses: 1,
        key: 'stamp_buy',
        icon: '印',
        hue: '25',
      },
    ],
  },
  {
    id: 'G02',
    name: '见闻印记',
    skills: [
      {
        id: 'G02a',
        name: '见闻',
        text: '场上首次出现新牌型时获得 1 点（最多 5 点）。',
        type: 'passive',
        uses: 5,
        key: 'newtype_point',
        icon: '闻',
        hue: '200',
      },
      {
        id: 'G02b',
        name: '印记',
        text: '满 3 点自动获得 A；满 5 点自动获得逢人配。',
        type: 'passive',
        uses: null,
        key: 'threshold_redeem',
        icon: '记',
        hue: '160',
      },
    ],
  },
  {
    id: 'G03',
    name: '炸影弃牌',
    skills: [
      {
        id: 'G03a',
        name: '炸影',
        text: '任意人出炸弹时，你须弃 1 张牌（可取消）。限 3 次。',
        type: 'passive',
        uses: 3,
        key: 'bomb_discard',
        icon: '炸',
        hue: '0',
      },
    ],
  },
  {
    id: 'G04',
    name: '顺手牵羊',
    skills: [
      {
        id: 'G04a',
        name: '顺取',
        text: '自己出顺子时，获得 1 张逢人配。限 1 次。',
        type: 'passive',
        uses: 1,
        key: 'own_straight_wild',
        icon: '顺',
        hue: '145',
      },
      {
        id: 'G04b',
        name: '牵羊',
        text: '他人出顺子时，可从该顺中拿 1 张入己手。限 2 次。',
        type: 'passive',
        uses: 2,
        key: 'steal_from_straight',
        icon: '羊',
        hue: '45',
      },
    ],
  },
  {
    id: 'G05',
    name: '快冲补给',
    skills: [
      {
        id: 'G05a',
        name: '快冲',
        text: '任意人出三带二时，若你手中有对子，随机选一对并生成同点牌，将该对补成三张（如手牌 AA22 可能变成 AAA 或 222）。无对子则不触发、不耗次。限 3 次。',
        type: 'passive',
        uses: 3,
        key: 'rush_refill',
        icon: '冲',
        hue: '320',
      },
    ],
  },
  {
    id: 'G06',
    name: '夺权截牌',
    skills: [
      {
        id: 'G06a',
        name: '夺权',
        text: '跟牌时：取上家刚出牌中最多 2 张入己手，并视为过牌。限 1 次。',
        type: 'active',
        uses: 1,
        key: 'seize_pass',
        icon: '夺',
        hue: '280',
      },
    ],
  },
  {
    id: 'G07',
    name: '开局馈赠',
    skills: [
      {
        id: 'G07a',
        name: '馈赠',
        text: '开局后可选最多 2 张手牌送给任意一人。限 1 次。',
        type: 'active',
        uses: 1,
        key: 'opening_gift',
        icon: '赠',
        hue: '55',
      },
    ],
  },
  {
    id: 'G08',
    name: '炸后抽骨',
    skills: [
      {
        id: 'G08a',
        name: '抽骨',
        text: '任意人出炸弹时，随机生成 J/Q/K 之一入手。限 3 次。',
        type: 'passive',
        uses: 3,
        key: 'bomb_loot_jqk',
        icon: '骨',
        hue: '15',
      },
    ],
  },
  {
    id: 'G09',
    name: '改牌风',
    skills: [
      {
        id: 'G09a',
        name: '改风',
        text: '场上连续 3 次同牌型后，将己手两张最小牌各升 1 级（生成替换）。',
        type: 'passive',
        uses: null,
        key: 'wind_upgrade',
        icon: '风',
        hue: '190',
      },
    ],
  },
  {
    id: 'G10',
    name: '干扰改型',
    skills: [
      {
        id: 'G10a',
        name: '改型',
        text: '弃掉 3 张点数≥Q 的牌，强制将上家刚出牌变为 A-2-3-4-5 顺。限 1 次。',
        type: 'active',
        uses: 1,
        key: 'force_a2345',
        icon: '扰',
        hue: '300',
      },
    ],
  },
  {
    id: 'G11',
    name: '让权辅助',
    skills: [
      {
        id: 'G11a',
        name: '让权',
        text: '有牌权时：弃两张最大牌，将牌权交给指定玩家。限 1 次。',
        type: 'active',
        uses: 1,
        key: 'cede_lead',
        icon: '让',
        hue: '210',
      },
    ],
  },
  {
    id: 'G12',
    name: '顺取配',
    skills: [
      {
        id: 'G12a',
        name: '顺配',
        text: '自己出顺子时，获得 1 张逢人配。限 1 次。',
        type: 'passive',
        uses: 1,
        key: 'own_straight_wild',
        icon: '配',
        hue: '130',
      },
    ],
  },
  {
    id: 'G13',
    name: '顺夺一张',
    skills: [
      {
        id: 'G13a',
        name: '顺夺',
        text: '他人出顺子时，可从该顺中拿 1 张入己手。限 2 次。',
        type: 'passive',
        uses: 2,
        key: 'steal_from_straight',
        icon: '夺',
        hue: '40',
      },
    ],
  },
  {
    id: 'G14',
    name: '过则蓄力',
    skills: [
      {
        id: 'G14a',
        name: '蓄力',
        text: '跟牌选择「过」时获得 1 点（最多 5 点）。',
        type: 'passive',
        uses: 5,
        key: 'pass_point',
        icon: '力',
        hue: '35',
      },
    ],
  },
  {
    id: 'G15',
    name: '见型蓄力',
    skills: [
      {
        id: 'G15a',
        name: '见型',
        text: '场上首次出现新牌型时获得 1 点（最多 5 点）。',
        type: 'passive',
        uses: 5,
        key: 'newtype_point',
        icon: '型',
        hue: '195',
      },
    ],
  },
  {
    id: 'G16',
    name: '三点得A',
    skills: [
      {
        id: 'G16a',
        name: '三点',
        text: '跟牌过牌得点；满 3 点得 A，满 5 点得逢人配。',
        type: 'passive',
        uses: 5,
        key: 'pass_point_redeem',
        icon: '三',
        hue: '170',
      },
    ],
  },
  {
    id: 'G17',
    name: '炸迫弃',
    skills: [
      {
        id: 'G17a',
        name: '炸迫',
        text: '任意人出炸弹时，你须弃 1 张牌（可取消）。限 3 次。',
        type: 'passive',
        uses: 3,
        key: 'bomb_discard',
        icon: '迫',
        hue: '350',
      },
    ],
  },
  {
    id: 'G18',
    name: '双蓄印牌',
    skills: [
      {
        id: 'G18a',
        name: '双蓄',
        text: '过牌得点（最多 5）；满 3 点得 A，满 5 点得逢人配（无主动买王）。',
        type: 'passive',
        uses: 5,
        key: 'pass_point_redeem',
        icon: '双',
        hue: '22',
      },
    ],
  },
];

export const GROUP_BY_ID = Object.fromEntries(SKILL_GROUPS.map((g) => [g.id, g]));

export function getGroup(id) {
  return GROUP_BY_ID[id] || null;
}

export function allGroupIds() {
  return SKILL_GROUPS.map((g) => g.id);
}

/** Shuffle helper (Fisher–Yates). */
export function shuffleIds(ids, rng = Math.random) {
  const a = ids.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Deal 12 distinct groups → 3 per seat. */
export function dealSkillOffers(rng = Math.random) {
  const picked = shuffleIds(allGroupIds(), rng).slice(0, 12);
  return [
    picked.slice(0, 3),
    picked.slice(3, 6),
    picked.slice(6, 9),
    picked.slice(9, 12),
  ];
}
