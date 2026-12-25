import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CONFIG, addItem, cloneConfig, moveItem, removeItem, validateConfig, windowLabel,
} from '@/lib/autoModelConfig';

describe('validateConfig(与后端 PUT 400 口径一致)', () => {
  it('默认配置合法', () => {
    expect(validateConfig(DEFAULT_CONFIG)).toBeNull();
    expect(validateConfig({})).toBeNull(); // 空对象 = 全默认
    expect(validateConfig({ chain: ['agent-plan', 'zai'], timeWindows: [] })).toBeNull();
  });

  it('链与 neverAutoSelect 必须是非空字符串数组', () => {
    expect(validateConfig({ chain: [] })).toMatch(/chain/);
    expect(validateConfig({ chain: 'zai' })).toMatch(/chain/);
    expect(validateConfig({ chain: ['zai', ''] })).toMatch(/chain/);
    expect(validateConfig({ neverAutoSelect: [] })).toMatch(/neverAutoSelect/);
    expect(validateConfig({ neverAutoSelect: [1] })).toMatch(/neverAutoSelect/);
  });

  it('时段窗:from 0–23、to 1–24 且 to>from', () => {
    expect(validateConfig({ timeWindows: [{ from: 8, to: 8 }] })).toMatch(/大于/);
    expect(validateConfig({ timeWindows: [{ from: -1, to: 8 }] })).toMatch(/from/);
    expect(validateConfig({ timeWindows: [{ from: 0, to: 25 }] })).toMatch(/to/);
    expect(validateConfig({ timeWindows: [{ from: 0, to: 8.5 }] })).toMatch(/to/);
    expect(validateConfig({ timeWindows: [{ from: 0, to: 8, chain: [] }] })).toMatch(/timeWindows.chain/);
    expect(validateConfig({ timeWindows: [{ from: 0, to: 8, chain: ['qianfan'] }] })).toBeNull();
    expect(validateConfig('nope')).toMatch(/JSON 对象/);
    expect(validateConfig([])).toMatch(/JSON 对象/);
  });

  it('冷却必须正数,models 值非空', () => {
    expect(validateConfig({ cooldownMs: 0 })).toMatch(/cooldownMs/);
    expect(validateConfig({ cooldownEscalatedMs: -1 })).toMatch(/cooldownEscalatedMs/);
    expect(validateConfig({ models: { zai: '' } })).toMatch(/models/);
    expect(validateConfig({ models: [] })).toMatch(/models/);
  });
});

describe('链操作', () => {
  const base = ['a', 'b', 'c'];
  it('moveItem 边界不动、返回新数组', () => {
    expect(moveItem(base, 0, -1)).toBe(base);
    expect(moveItem(base, 2, 1)).toBe(base);
    expect(moveItem(base, 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(base, 2, -1)).toEqual(['a', 'c', 'b']);
    expect(base).toEqual(['a', 'b', 'c']);
  });
  it('addItem 去空白去重、空串原样', () => {
    expect(addItem(base, ' a ')).toBe(base);
    expect(addItem(base, '  ')).toBe(base);
    expect(addItem(base, 'd')).toEqual(['a', 'b', 'c', 'd']);
  });
  it('removeItem 越界不动', () => {
    expect(removeItem(base, 9)).toBe(base);
    expect(removeItem(base, 1)).toEqual(['a', 'c']);
  });
  it('windowLabel / cloneConfig 深拷贝', () => {
    expect(windowLabel({ from: 0, to: 8, chain: [] })).toBe('0–8');
    const copy = cloneConfig(DEFAULT_CONFIG);
    copy.chain.push('x');
    copy.timeWindows[0].chain.push('x');
    expect(DEFAULT_CONFIG.chain).not.toContain('x');
    expect(DEFAULT_CONFIG.timeWindows[0].chain).not.toContain('x');
    expect(validateConfig(copy)).toBeNull();
  });
});
