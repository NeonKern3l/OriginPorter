// Tagged structured-clone serializer. JSON-safe output, honest round-trip.
// Works in extension pages, injected page scripts, and Node tests.
(function (root) {
  'use strict';

  const TYPED = {
    Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array,
    Int32Array, Uint32Array, Float32Array, Float64Array,
    BigInt64Array, BigUint64Array,
  };

  async function blobToBase64(blob) {
    // FileReader first: in Firefox's content-script sandbox, wrapping
    // a page ArrayBuffer in a sandbox Uint8Array throws "Permission
    // denied to access property constructor". Data URL reads do not.
    if (typeof FileReader !== 'undefined') {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return String(dataUrl).split(',')[1] || '';
    }
    return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
  }

  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function base64ToBytes(text) {
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  async function encode(value, seen, nextId, depth) {
    if ((depth || 0) > 500) throw new Error('Value nested deeper than 500 levels. Snapshot refused that record.');
    if (value === undefined) return { $t: 'undefined' };
    if (value === null) return null;
    const kind = typeof value;
    if (kind === 'string' || kind === 'boolean') return value;
    if (kind === 'number') {
      if (Number.isNaN(value)) return { $t: 'number', v: 'NaN' };
      if (value === Infinity) return { $t: 'number', v: 'Infinity' };
      if (value === -Infinity) return { $t: 'number', v: '-Infinity' };
      if (Object.is(value, -0)) return { $t: 'number', v: '-0' };
      return value;
    }
    if (kind === 'bigint') return { $t: 'bigint', v: value.toString() };
    if (kind === 'function' || kind === 'symbol') return { $t: 'unsupported', v: kind };

    if (seen.has(value)) return { $t: 'ref', id: seen.get(value) };
    const id = nextId.value++;
    seen.set(value, id);
    const tag = (name, extra) => Object.assign({ $t: name, id }, extra);

    if (value instanceof Date) return tag('date', { v: Number.isNaN(value.getTime()) ? 'NaN' : value.getTime() });
    if (value instanceof RegExp) return tag('regexp', { source: value.source, flags: value.flags });
    if (value instanceof ArrayBuffer) {
      return tag('arraybuffer', { v: bytesToBase64(new Uint8Array(value)) });
    }
    if (ArrayBuffer.isView(value)) {
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
      if (value instanceof DataView) return tag('dataview', { v: bytesToBase64(bytes) });
      return tag('typedarray', { name: value.constructor.name, v: bytesToBase64(bytes) });
    }
    if (typeof Blob !== 'undefined' && value instanceof Blob) {
      const out = tag('blob', { type: value.type, v: await blobToBase64(value) });
      if (typeof File !== 'undefined' && value instanceof File) {
        out.$t = 'file';
        out.name = value.name;
        out.lastModified = value.lastModified;
      }
      return out;
    }
    if (value instanceof Map) {
      const entries = [];
      for (const [k, v] of value) entries.push([await encode(k, seen, nextId, depth+1), await encode(v, seen, nextId, depth+1)]);
      return tag('map', { entries });
    }
    if (value instanceof Set) {
      const items = [];
      for (const item of value) items.push(await encode(item, seen, nextId, depth+1));
      return tag('set', { items });
    }
    if (Array.isArray(value)) {
      const items = [];
      for (let i = 0; i < value.length; i++) {
        items.push(i in value ? await encode(value[i], seen, nextId, depth+1) : { $t: 'hole' });
      }
      const extra = {};
      for (const key of Object.keys(value)) {
        if (!/^\d+$/.test(key)) {
          Object.defineProperty(extra, key, { value: await encode(value[key], seen, nextId, depth+1), enumerable: true, writable: true, configurable: true });
        }
      }
      return tag('array', { items, extra });
    }
    if (value instanceof Error) {
      return tag('error', { name: value.name, message: value.message });
    }
    const props = {};
    for (const key of Object.keys(value)) {
      Object.defineProperty(props, key, { value: await encode(value[key], seen, nextId, depth+1), enumerable: true, writable: true, configurable: true });
    }
    const proto = Object.getPrototypeOf(value);
    const plain = proto === Object.prototype || proto === null;
    const out = tag('object', { props });
    if (!plain && value.constructor && value.constructor.name) out.className = value.constructor.name;
    return out;
  }

  function decode(node, registry) {
    if (node === null || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map((item) => decode(item, registry));
    const type = node.$t;
    if (!type) {
      const out = {};
      for (const key of Object.keys(node)) out[key] = decode(node[key], registry);
      return out;
    }
    switch (type) {
      case 'undefined': return undefined;
      case 'unsupported': return undefined;
      case 'number':
        if (node.v === 'NaN') return NaN;
        if (node.v === 'Infinity') return Infinity;
        if (node.v === '-Infinity') return -Infinity;
        return -0;
      case 'bigint': return BigInt(node.v);
      case 'ref': return registry.get(node.id);
      case 'date': {
        const out = new Date(node.v === 'NaN' ? NaN : node.v);
        registry.set(node.id, out);
        return out;
      }
      case 'regexp': {
        const out = new RegExp(node.source, node.flags);
        registry.set(node.id, out);
        return out;
      }
      case 'arraybuffer': {
        const bytes = base64ToBytes(node.v);
        const out = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        registry.set(node.id, out);
        return out;
      }
      case 'dataview': {
        const bytes = base64ToBytes(node.v);
        const out = new DataView(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
        registry.set(node.id, out);
        return out;
      }
      case 'typedarray': {
        const Ctor = TYPED[node.name];
        if (!Ctor) throw new Error('Unknown typed array: ' + node.name);
        const bytes = base64ToBytes(node.v);
        const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        const out = new Ctor(buffer);
        registry.set(node.id, out);
        return out;
      }
      case 'blob': {
        const out = new Blob([base64ToBytes(node.v)], { type: node.type || '' });
        registry.set(node.id, out);
        return out;
      }
      case 'file': {
        const out = new File([base64ToBytes(node.v)], node.name || 'file', {
          type: node.type || '',
          lastModified: node.lastModified || 0,
        });
        registry.set(node.id, out);
        return out;
      }
      case 'map': {
        const out = new Map();
        registry.set(node.id, out);
        for (const [k, v] of node.entries) out.set(decode(k, registry), decode(v, registry));
        return out;
      }
      case 'set': {
        const out = new Set();
        registry.set(node.id, out);
        for (const item of node.items) out.add(decode(item, registry));
        return out;
      }
      case 'array': {
        const out = [];
        registry.set(node.id, out);
        node.items.forEach((item, i) => {
          if (item && item.$t === 'hole') out.length = i + 1;
          else out[i] = decode(item, registry);
        });
        for (const key of Object.keys(node.extra || {})) {
          Object.defineProperty(out, key, { value: decode(node.extra[key], registry), enumerable: true, writable: true, configurable: true });
        }
        return out;
      }
      case 'error': {
        const out = new Error(node.message);
        out.name = node.name || 'Error';
        registry.set(node.id, out);
        return out;
      }
      case 'object': {
        const out = {};
        registry.set(node.id, out);
        for (const key of Object.keys(node.props)) Object.defineProperty(out, key, { value: decode(node.props[key], registry), enumerable: true, writable: true, configurable: true });
        return out;
      }
      default:
        throw new Error('Unknown encoded type: ' + type);
    }
  }

  const api = {
    async encodeValue(value) {
      return encode(value, new Map(), { value: 1 }, 0);
    },
    decodeValue(node) {
      return decode(node, new Map());
    },
    bytesToBase64,
    blobToBase64,
    base64ToBytes,
  };

  root.OriginPorterSerializer = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
