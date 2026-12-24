const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
const persistence = require('../persistence.js');
const KEY = 'archPackageClickerSave_v2';
function boot(initial, {blocked = false, now = 10_000} = {}) {
  const nodes = new Map();
  const storage = new Map(initial === undefined ? [] : [[KEY, initial]]);
  const intervals = [];
  const makeNode = () => ({style:{}, listeners:{}, textContent:'', innerText:'',
    addEventListener(event, fn) { this.listeners[event] = fn; }});
  class Clock extends Date { static now() { return now; } }
  const context = vm.createContext({
    ClickerPersistence:persistence, Date:Clock, Intl, Math:Object.assign(Object.create(Math), {random:()=>1}),
    document:{hidden:false, addEventListener(){}, getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, makeNode());
      return nodes.get(id);
    }},
    window:{addEventListener(){}, confirm:()=>true},
    localStorage:{getItem(k) { if (blocked) throw Error('denied'); return storage.get(k)||null; },
      setItem(k,v) { if (blocked) throw Error('denied'); storage.set(k,v); }},
    setTimeout(){}, setInterval(fn) { intervals.push(fn); }
  });
  vm.runInContext(source, context);
  return {nodes, storage, intervals, run: code=>vm.runInContext(code, context), setNow:v=>{now=v;}};
}
const save = (extra = {}) => JSON.stringify({packages:0,totalPackages:0,
  automationUpgrades:[{name:'pacbot',count:10}], ...extra});

test('startup survives corrupt or unavailable storage and retains the original', () => {
  const game = boot('{broken');
  game.nodes.get('main-click-btn').listeners.click();
  assert.equal(game.run('packages'), 1);
  game.run('saveGame()');
  assert.equal(game.storage.get(KEY), '{broken');
  assert.match(game.nodes.get('save-status').textContent, /nicht lesbar/);
  const denied = boot(undefined, {blocked:true});
  denied.nodes.get('main-click-btn').listeners.click();
  assert.equal(denied.run('packages'), 1);
});
test('offline production is consumed once, capped and independent of saved prices', () => {
  const now = 100_000_000;
  const game = boot(save({savedAt: now - 12*3600*1000, systemMultiplier:9999}), {now});
  assert.equal(game.run('packages'), 8*3600);
  assert.equal(game.run('pps'), 1);
  const reloaded = boot(game.storage.get(KEY), {now});
  assert.equal(reloaded.run('packages'), 8*3600);
});
test('a prestige at, below and above the safe integer limit survives a reload', () => {
  const limit = Number.MAX_SAFE_INTEGER;
  for (const rep of [limit - 1, limit, limit + 1, 1e94]) {
    const game = boot(save({totalPackages:rep * 1_000_000}));
    game.run('startOver()');
    assert.equal(game.run('aurReputation'), rep);
    const reloaded = boot(game.storage.get(KEY));
    assert.equal(reloaded.run('aurReputation'), rep);
    assert.equal(reloaded.run('archCredits'), game.run('archCredits'));
    assert.equal(reloaded.run('pps'), game.run('pps'));
  }
});
test('a save that an older version wrote above that limit is restored', () => {
  const written = '{"version":3,"savedAt":10000,"packages":299999999999993,"totalPackages":300000000000003,' +
    '"aurReputation":10000000000000000,"archCredits":2000000000000003,"automationUpgrades":[{"name":"pacbot","count":1},' +
    '{"name":"compiler","count":0},{"name":"aur_helper","count":0},{"name":"derivate","count":0}],"clickUpgrades":[' +
    '{"name":"opt_mouse","count":0},{"name":"mech_key","count":0},{"name":"caching","count":0}],"systemUpgrades":[' +
    '{"name":"multi_core","count":0}],"metaUpgrades":[{"name":"meta_rep_eff","count":0},{"name":"meta_pps_rep","count":0},' +
    '{"name":"meta_click","count":2}]}';
  const game = boot(written);
  assert.equal(game.run('aurReputation'), 1e16);
  assert.equal(game.run('archCredits'), 2000000000000003);
  assert.equal(game.run('packages'), 299999999999993);
  assert.equal(game.storage.get(KEY), written);
});
test('the largest upgrade count that the game can pay for survives a reload', () => {
  const game = boot(save());
  game.run('while (automationUpgrades[0].cost <= 1e100) { packages = totalPackages = 1e100; buyAutomationUpgrade(0); }');
  game.run('saveGame()');
  assert.equal(game.run('automationUpgrades[0].count'), 1632);
  assert.equal(boot(game.storage.get(KEY)).run('automationUpgrades[0].count'), 1632);
});
test('elapsed production settles before a purchase changes the rate', () => {
  const game = boot(save({packages:1000,totalPackages:1000}), {now:10_000});
  game.setNow(20_000);
  game.run('buyAutomationUpgrade(1)');
  assert.equal(game.run('packages'), 910); // 10 seconds at 1 PPS, then 100 spent
  assert.equal(game.run('pps'), 2);
  game.setNow(25_000);
  game.run('gameLoop()');
  assert.equal(game.run('packages'), 920);
});
test('production continues after the system clock is set back', () => {
  const game = boot(save(), {now:10_000_000});
  game.setNow(6_400_000); // one hour back: nothing is credited for the jump itself
  game.run('gameLoop()');
  assert.equal(game.run('packages'), 0);
  game.setNow(6_410_000);
  game.run('gameLoop()');
  assert.equal(game.run('packages'), 10); // 10 seconds at 1 PPS
});
test('invalid imports cannot partly replace live state', () => {
  const game = boot(save({packages:40,totalPackages:40}));
  assert.throws(() => game.run('restoreGame({packages:999, totalPackages:999, automationUpgrades:{}})'));
  assert.equal(game.run('packages'), 40);
  assert.equal(game.run('pps'), 1);
});
test('prestige preserves meta upgrades while resetting automation', () => {
  const game = boot(save({packages:0,totalPackages:5_000_000, metaUpgrades:[{name:'meta_click',count:2}]}));
  game.run('startOver()');
  assert.equal(game.run('aurReputation'), 5);
  assert.equal(game.run('archCredits'), 1);
  assert.equal(game.run('automationUpgrades[0].count'), 0);
  assert.equal(game.run('metaUpgrades[2].count'), 2);
  assert.equal(JSON.parse(game.storage.get(KEY)).aurReputation, 5);
});
test('the shown prestige requirement is the one the button enforces', () => {
  for (const [rep, shown] of [[0, '1.000.000'], [5, '6.000.000']]) {
    const need = (rep + 1) * 1_000_000;
    const below = boot(save({packages:0,totalPackages:need - 1,aurReputation:rep,automationUpgrades:[]}));
    assert.equal(below.nodes.get('prestige-req').innerText, shown);
    assert.equal(below.nodes.get('prestige-btn').disabled, true);
    const reached = boot(save({packages:0,totalPackages:need,aurReputation:rep,automationUpgrades:[]}));
    assert.equal(reached.nodes.get('prestige-btn').disabled, false);
  }
});
