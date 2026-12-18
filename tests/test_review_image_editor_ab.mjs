import assert from 'node:assert/strict';
import {readReviewEditorSettings, reviewComparisonFraction, reviewComparisonMode} from '../web/js/review_image_editor.js';

for(const mode of ['side-by-side','top-bottom','wipe'])assert.equal(reviewComparisonMode(mode),mode);
assert.equal(reviewComparisonMode('bad'),'side-by-side');
const box={left:100,top:50,width:400,height:600};
assert.equal(reviewComparisonFraction('wipe',200,300,box),.25);
assert.equal(reviewComparisonFraction('top-bottom',200,200,box),.25);
assert.equal(reviewComparisonFraction('wipe',-100,0,box),0);
assert.equal(reviewComparisonFraction('top-bottom',0,1000,box),1);
assert.equal(reviewComparisonFraction('wipe',200,100,{left:100,top:50,width:0,height:600}),.5);
const original=readReviewEditorSettings({enabled:true,exposure:1});
const viewed=readReviewEditorSettings({...original,comparisonMode:'wipe',comparisonSource:'reference',comparisonPosition:.8});
assert.deepEqual(viewed,original,'view controls are not image processing settings');
console.log('Review A/B mode normalization, pointer axes/bounds and recipe independence: PASS');
