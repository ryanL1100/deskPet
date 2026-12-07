const names = {
  "black-cat": "黑猫",
  shiba: "柴犬",
  "lop-rabbit": "垂耳兔",
  "red-panda": "小熊猫",
  capybara: "水豚",
  "sea-otter": "海獭",
  penguin: "企鹅",
  fox: "赤狐",
  "snow-leopard": "雪豹",
  hedgehog: "刺猬",
  "sugar-glider": "蜜袋鼯",
  alpaca: "羊驼",
  seal: "小海豹",
  platypus: "鸭嘴兽",
  elephant: "小象",
  chameleon: "变色龙",
  "snowy-owl": "雪鸮",
  dormouse: "山眠",
} as const;

export type PetModel = keyof typeof names;

export function petAsset(model: PetModel, asset: "portrait.png" | "seat.png" | "follow/frames.png") {
  return `./pet/${model}/${asset}`;
}

export const petModels = (Object.keys(names) as PetModel[]).map((id) => ({
  id,
  name: names[id],
  preview: petAsset(id, "portrait.png"),
}));

export function isPetModel(value: unknown): value is PetModel {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(names, value);
}
