// Run with Node and the project's own TypeScript compiler. No WebGL context required.
const fs = require('node:fs');
const ts = require('typescript');
const test = require('node:test');
const assert = require('node:assert/strict');
require.extensions['.ts'] = (module, path) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(path, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  module._compile(outputText, path);
};
const { Circuit } = require('../src/sim/Circuit.ts');
const { F1Physics } = require('../src/sim/F1Physics.ts');
const { gridSlotDistance, GRID_PLAYER_SLOT, GRID_LINE_NODE } = require('../src/sim/AICars.ts');

for (const [id, length] of Object.entries({
  monza: 5793, spa: 7004, redbullring: 4318, suzuka: 5807, silverstone: 5891, monaco: 3337,
})) {
  test(id + ' — length, grid, surface continuity and projection', () => {
    const c = new Circuit(id);
    assert.ok(Math.abs(c.totalLength - length) < 0.1);
    assert.equal(c.nodes[GRID_LINE_NODE].progress, 0);
    assert.ok(gridSlotDistance(c, 0) < -3);
    assert.ok(Math.abs(gridSlotDistance(c, GRID_PLAYER_SLOT) + length - c.nodes[c.gridIndex].dist) < 0.01);
    const car = new F1Physics(c);
    for (let i = 0; i < 240; i++) car.step(1 / 240, 0, 1, 0);
    assert.ok(car.telemetry.speedKmh > 0 && !car.telemetry.damage.lastImpact);
    for (const [i, node] of c.nodes.entries()) {
      const { x, y, z } = node.pos;
      const sample = c.samplePoint(x, z, -1, y);
      assert.ok(Math.abs(sample.height - y) < 0.1, 'wrong elevation at ' + i);
      assert.ok(Math.abs(sample.progress - node.progress) < 0.001, 'wrong deck at ' + i);
      assert.ok(Number.isFinite(node.idealSpeedMs) && node.idealSpeedMs > 0);
      assert.ok(Math.abs(node.tangent.y) < 0.2);
      assert.ok(sample.wallPenetration === 0 && sample.surface === 'asphalt');
      car.x = x; car.z = z;
      assert.equal(car.wallContact(sample, -node.tangent.x, -node.tangent.z), null);
    }
    if (id === 'suzuka') {
      const { overIdx, underIdx } = c.crossover;
      assert.ok(c.nodes[overIdx].pos.y - c.nodes[underIdx].pos.y > 6);
    }
    if (id === 'monaco') assert.ok(c.nodes.some(n => n.isTunnel));
  });
}

test('Wet launch does not upshift on wheelspin alone', () => {
  const car = new F1Physics(new Circuit('monza'));
  car.settings.weather = 'wet';
  for (let i = 0; i < 480; i++) {
    car.step(1 / 240, 0, 1, 0);
    if (car.telemetry.speedKmh < 40) assert.equal(car.telemetry.gear, 1);
  }
  assert.ok(car.telemetry.speedKmh > 30);
});

test('Wall hits occur at the nose before the centre of mass reaches the wall', () => {
  const c = new Circuit('monza');
  for (const sign of [-1, 1]) {
    const car = new F1Physics(c);
    const n = c.nodes[3];
    car.x = n.pos.x; car.z = n.pos.z;
    car.yaw = Math.atan2(-sign * n.right.x, -sign * n.right.z);
    car.vf = 45;
    car.wheelOmega.fill(45 / 0.36);
    car.settings.steeringAssist = false;
    for (let i = 0; i < 180 && !car.telemetry.damage.lastImpact; i++) car.step(1 / 240, 0, 0, 0);
    const t = car.telemetry;
    assert.equal(t.damage.lastImpact?.zone, 'front-center');
    assert.ok(t.damage.noseCone > 0.5);
    const limit = sign === 1 ? n.rightBarrierDist : n.leftBarrierDist;
    assert.ok(Math.abs(t.trackSample.lateralOffset) < limit - 2);
    car.resetToStart();
    assert.equal(car.telemetry.damage.overall, 0);
  }
});
