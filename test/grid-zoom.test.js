import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clampThumbSize, gridCellWidth, pinchSize, previewSizeForCell, stepThumbSize, THUMB_MAX, THUMB_MIN,
} from '../public/grid-zoom.js';

test('clamps and quantises thumbnail sizes', () => {
  assert.equal(clampThumbSize(10), THUMB_MIN);
  assert.equal(clampThumbSize(5000), THUMB_MAX);
  assert.equal(clampThumbSize(233), 230);
  assert.equal(clampThumbSize('nope'), 220);
});

test('derives the real cell width of an auto-fill grid', () => {
  // iPad 13" landscape gallery area next to the sidebar.
  assert.deepEqual(gridCellWidth(1040, 220, 16), { columns: 4, cellWidth: 248 });
  assert.equal(gridCellWidth(1040, 720, 16).columns, 1);
  assert.equal(gridCellWidth(300, 720, 16).cellWidth, 300);
});

test('picks a sharper preview for large cells on Retina screens', () => {
  assert.equal(previewSizeForCell(150, 2), 320);
  assert.equal(previewSizeForCell(248, 2), 640);
  assert.equal(previewSizeForCell(300, 1), 320);
  assert.equal(previewSizeForCell(400, 1), 640);
});

test('pinch and step sizing stay within bounds', () => {
  assert.equal(pinchSize(200, 100, 200), 400);
  assert.equal(pinchSize(200, 100, 10), THUMB_MIN);
  assert.equal(pinchSize(200, 0, 100), 200);
  assert.equal(stepThumbSize(200, 1), 250);
  assert.equal(stepThumbSize(200, -1), 160);
  assert.equal(stepThumbSize(THUMB_MAX, 1), THUMB_MAX);
});
