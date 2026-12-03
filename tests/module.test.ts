import { describe, expect, it } from 'vitest';
import Module from '../src/module.js';

class TestModule extends Module {
  public readonly name = 'test';
  public installed = 0;

  public install() {
    this.installed += 1;
    return {};
  }

  public async mentionHook() {
    return true;
  }

  public async timeoutCallback() {
    return undefined;
  }
}

class DisabledModule extends Module {
  public readonly name = 'disabled';
  public install() {
    return false as const;
  }
}

class FailingModule extends Module {
  public readonly name = 'failing';
  public install(): never {
    throw new Error('install failed');
  }
}

describe('Module.getHooks', () => {
  it('auto-registers hooks defined on the class', () => {
    const module = new TestModule();
    const hooks = module.getHooks();
    expect(typeof hooks.mentionHook).toBe('function');
    expect(typeof hooks.timeoutCallback).toBe('function');
    expect(module.getInstallState()).toBe('active');
  });

  it('returns no hooks when install() returns false', () => {
    const module = new DisabledModule();
    expect(module.getHooks()).toEqual({});
    expect(module.getInstallState()).toBe('disabled');
  });

  it('records a failed install state and rethrows the original error', () => {
    const module = new FailingModule();
    expect(() => module.getHooks()).toThrow('install failed');
    expect(module.getInstallState()).toBe('failed');
  });
});
