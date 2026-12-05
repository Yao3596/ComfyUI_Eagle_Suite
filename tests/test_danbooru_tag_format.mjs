import assert from 'node:assert/strict';
import { displayDanbooruTag } from '../web/js/danbooru_tag_format.js';

for (const [input, expected] of [
  ['black_hair', 'black hair'], ['Aqua_(KonoSuba)', 'Aqua (KonoSuba)'],
  ['(blue_eyes:1.25)', '(blue eyes:1.25)'], ['^_^, o_o, T_T, >_<', '^_^, o_o, T_T, >_<'],
  ['score_7', 'score_7'], ['<lora:my_model:0.7>', '<lora:my_model:0.7>'],
  ['embedding:my_model', 'embedding:my_model'], ['__my_wildcard__', '__my_wildcard__'],
]) assert.equal(displayDanbooruTag(input), expected, input);
console.log('Danbooru tag display: 8 cases passed');
