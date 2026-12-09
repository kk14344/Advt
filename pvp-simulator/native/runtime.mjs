// Load the pinned, unmodified System.register gameplay modules without Cocos.
import fs from 'node:fs';
import vm from 'node:vm';

const definitions = new Map(), instances = new Map();
const helpers = {
  extends: Object.assign,
  objectWithoutPropertiesLoose(object, excluded) {
    return Object.fromEntries(Object.entries(object).filter(([key]) => !excluded.includes(key)));
  },
  createForOfIteratorHelperLoose(value) { const it = value[Symbol.iterator](); return it.next.bind(it); },
  inheritsLoose(child, parent) {
    child.prototype = Object.create(parent.prototype, {constructor: {value: child, configurable: true, writable: true}});
    Object.setPrototypeOf(child, parent);
  },
  wrapNativeSuper: Type => Type,
  createClass(Type, members, statics) {
    for (const [target, properties] of [[Type.prototype, members], [Type, statics]])
      for (const p of properties || []) Object.defineProperty(target, p.key,
        {...p, configurable: true, enumerable: false, ...(p.value ? {writable: true} : {})});
    return Type;
  },
};
const register = (name, deps, declare) => definitions.set(name, {deps, declare});
const source = fs.readFileSync(new URL('./battle_v2_native.js', import.meta.url), 'utf8');
vm.runInThisContext('(function(System){\n' + source + '\n})', {filename: 'battle_v2_native.js'})({register});

export function nativeModule(name) {
  if (name === 'cc') return {cclegacy: {_RF: {push() {}, pop() {}}}};
  if (name.endsWith('rollupPluginModLoBabelHelpers.js')) return helpers;
  if (!name.startsWith('chunks://')) name = 'chunks:///_virtual/' + name.replace(/\.ts$/, '') + '.ts';
  if (instances.has(name)) return instances.get(name);
  const def = definitions.get(name);
  if (!def) throw Error('Missing native module: ' + name);
  const out = {};
  instances.set(name, out);
  const registration = def.declare((key, value) => {
    if (typeof key === 'object') return Object.assign(out, key);
    out[key] = value;
    return value;
  }, {id: name, meta: {url: name}});
  def.deps.forEach((dependency, index) => registration.setters[index]?.(
    nativeModule(dependency.startsWith('.') ? new URL(dependency, name).href : dependency)));
  registration.execute();
  return out;
}
