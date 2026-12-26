export const chinese = (text) =>
  /[\p{Script=Han}]/u.test(text) &&
  !/[\p{Script=Latin}\p{Script=Thai}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
