/** The nine user-designed groups. Description text is copied verbatim from the reference. */
const skill = (id, text, type, uses, key, icon, hue) => ({
  id, name: '技能组' + Number(id.slice(1, 3)), text, type, uses, key, icon, hue,
});
export const SKILL_GROUPS = [
  { id: 'G01', name: '技能组1', skills: [
    skill('G01a', '被动，轮到你压牌时，若选择不压，则积累1点“点数”，限5次', 'passive', 5, 'pass_point', '蓄', '38'),
    skill('G01b', '主动，可消耗2点点数获取一张【小王】、消耗3点点数获取一张【大王】、消耗4点点数获取一张【逢人配】级牌，限1次', 'active', 1, 'stamp_buy', '印', '25'),
  ] },
  { id: 'G02', name: '技能组2', skills: [
    skill('G02a', '被动，当任意玩家打出1种新牌型时，积累1点点数，限5次', 'passive', 5, 'newtype_point', '型', '200'),
    skill('G02b', '被动，拥有3点点数时，立即获得对【A】，拥有5点点数时，获取一张【逢人配】级牌 无限次数（因为点数最高5点，所以最多也只能获得对A和一张级牌）', 'passive', null, 'threshold_redeem', '配', '160'),
  ] },
  { id: 'G03', name: '技能组3', skills: [
    skill('G03a', '被动，当场上有玩家打出炸弹时，你选择弃置1张手牌 限3次', 'passive', 3, 'bomb_discard', '弃', '0'),
  ] },
  { id: 'G04', name: '技能组4', skills: [
    skill('G04a', '被动，你打出顺子后，获取一张【逢人配】级牌，限1次', 'passive', 1, 'own_straight_wild', '配', '145'),
    skill('G04b', '被动，其他任意玩家打出顺子时，你可以从这个顺子中选择1张牌放到自己的手牌 限2次', 'passive', 2, 'steal_from_straight', '取', '45'),
  ] },
  { id: 'G05', name: '技能组5', skills: [
    skill('G05a', '被动，场上任意玩家打出三张或三带二时，将你手牌中的对子补充至三张 限3次', 'passive', 3, 'rush_refill', '补', '320'),
  ] },
  { id: 'G06', name: '技能组6', skills: [
    skill('G06a', '主动，随机从JQK中获得1张牌加入手牌，限3次', 'active', 3, 'random_jqk', '抽', '15'),
  ] },
  { id: 'G07', name: '技能组7', skills: [
    skill('G07a', '被动，开局时，你可以选择将最多两张手牌交给其他任意一名玩家 限1次', 'passive', 1, 'opening_gift', '赠', '55'),
    skill('G07b', '主动，若你拥有牌权，可以弃掉自己最大的2张牌，将牌权选择交给另一名玩家，限1次', 'active', 1, 'cede_lead', '让', '210'),
  ] },
  { id: 'G08', name: '技能组8', skills: [
    skill('G08a', '主动，轮到你压牌时，你可以从上一个玩家打出的牌中选择至多2张牌，然后跳过压牌 限1次', 'active', 1, 'seize_pass', '取', '280'),
  ] },
  { id: 'G09', name: '技能组9', skills: [
    skill('G09a', '主动，轮到你压牌时，可以弃置3张大于等于【Q】的牌，将上一手玩家的牌变成【A2345】顺子。限1次', 'active', 1, 'force_a2345', '改', '300'),
  ] },
];
export const GROUP_BY_ID = Object.fromEntries(SKILL_GROUPS.map(g => [g.id, g]));
export const getGroup = id => GROUP_BY_ID[id] || null;
export const allGroupIds = () => SKILL_GROUPS.map(g => g.id);
export function shuffleIds(ids, rng = Math.random) {
  const a = ids.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
/** Draw eight distinct groups out of nine; three offers per player, choose one.
 *  Each seat gets three different groups; groups may repeat across seats since
 *  4×3 = 12 offers but only 8 groups are in play. */
export function dealSkillOffers(rng = Math.random) {
  const picked = shuffleIds(allGroupIds(), rng).slice(0, 8);
  return Array.from({length: 4}, () => shuffleIds(picked, rng).slice(0, 3));
}
