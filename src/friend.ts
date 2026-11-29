import { randomBytes } from 'node:crypto';
import 藍 from '@/ai.js';
import { bindThis } from '@/decorators.js';
import type { User } from '@/misskey/types.js';
import IModule from '@/module.js';
import getDate from '@/utils/get-date.js';

/**
 * friends コレクションに永続化する最小限のユーザー情報。
 * MisskeyのUserオブジェクトは1件あたり数KBあり、全件保存すると
 * memory.json の大半を占めるため、利用されているフィールドだけに絞る。
 * 利用箇所: acct (username/host), birthday 検索 (birthday), 表示名 (name)
 */
export type FriendUser = {
  id: string;
  username: string;
  host?: string | null;
  name?: string | null;
  birthday?: string | null;
};

export type FriendDoc = {
  userId: string;
  user: FriendUser;
  name?: string | null;
  love?: number;
  lastLoveIncrementedAt?: string;
  todayLoveIncrements?: number;
  perModulesData?: any;
  married?: boolean;
  transferCode?: string;
  reversiStrength?: number | null;
  /** このユーザーとの最終インタラクション時刻。長期間ない友達は掃除対象 */
  lastInteractedAt?: number;
};

export default class Friend {
  private ai: 藍;

  public get userId() {
    return this.doc.userId;
  }

  public get name() {
    return this.doc.name;
  }

  public get love() {
    return this.doc.love || 0;
  }

  public get married() {
    return this.doc.married;
  }

  public doc: FriendDoc;

  constructor(ai: 藍, opts: { user?: User; doc?: FriendDoc }) {
    this.ai = ai;

    if (opts.user) {
      this.doc = this.ai.repos.friends.upsert(opts.user);
    } else if (opts.doc) {
      this.doc = opts.doc;
    } else {
      throw new Error('No friend info specified');
    }
  }

  @bindThis
  public updateUser(user: Partial<User>) {
    // 永続化するのは FriendUser のフィールドだけに絞る
    const u = user as Partial<FriendUser>;
    this.doc.user = {
      ...this.doc.user,
      ...(u.id !== undefined ? { id: u.id } : {}),
      ...(u.username !== undefined ? { username: u.username } : {}),
      ...(u.host !== undefined ? { host: u.host } : {}),
      ...(u.name !== undefined ? { name: u.name } : {}),
      ...(u.birthday !== undefined ? { birthday: u.birthday } : {}),
    };
    this.save();
  }

  @bindThis
  public getPerModulesData(module: IModule) {
    if (this.doc.perModulesData == null) {
      this.doc.perModulesData = {};
      this.doc.perModulesData[module.name] = {};
      this.save();
    } else if (this.doc.perModulesData[module.name] == null) {
      this.doc.perModulesData[module.name] = {};
      this.save();
    }

    return this.doc.perModulesData[module.name];
  }

  @bindThis
  public setPerModulesData(module: IModule, data: any) {
    if (this.doc.perModulesData == null) {
      this.doc.perModulesData = {};
    }

    this.doc.perModulesData[module.name] = data;

    this.save();
  }

  @bindThis
  public incLove(amount = 1) {
    const today = getDate();

    if (this.doc.lastLoveIncrementedAt != today) {
      this.doc.todayLoveIncrements = 0;
    }

    // 1日に上げられる親愛度は最大3
    if (
      this.doc.lastLoveIncrementedAt == today &&
      (this.doc.todayLoveIncrements || 0) >= 3
    )
      return;

    if (this.doc.love == null) this.doc.love = 0;
    this.doc.love += amount;

    // 最大 100
    if (this.doc.love > 100) this.doc.love = 100;

    this.doc.lastLoveIncrementedAt = today;
    this.doc.todayLoveIncrements = (this.doc.todayLoveIncrements || 0) + amount;
    this.save();

    this.ai.log(`💗 ${this.userId} +${amount}`);
  }

  @bindThis
  public decLove(amount = 1) {
    // 親愛度MAXなら下げない
    if (this.doc.love === 100) return;

    if (this.doc.love == null) this.doc.love = 0;
    this.doc.love -= amount;

    // 最低 -30
    if (this.doc.love < -30) this.doc.love = -30;

    // 親愛度マイナスなら名前を忘れる
    if (this.doc.love < 0) {
      this.doc.name = null;
    }

    this.save();

    this.ai.log(`💢 ${this.userId} -${amount}`);
  }

  @bindThis
  public async forceSetLove(amount: number): Promise<void> {
    this.doc.love = amount;

    // 最大 100 に切り詰める（必要な場合）
    if (this.doc.love > 100) this.doc.love = 100;

    // 最低 -30 に切り詰める（必要な場合）
    if (this.doc.love < -30) this.doc.love = -30;

    await this.save(); // awaitを追加

    this.ai.log(`💗 ${this.userId} (forced) set to ${amount}`);
  }

  @bindThis
  public updateName(name: string) {
    this.doc.name = name;
    this.save();
  }

  @bindThis
  public updateReversiStrength(strength: number | null) {
    if (strength == null) {
      this.doc.reversiStrength = null;
      this.save();
      return;
    }

    if (strength < 0) strength = 0;
    if (strength > 5) strength = 5;
    this.doc.reversiStrength = strength;
    this.save();
  }

  @bindThis
  public save() {
    this.ai.repos.friends.save(this.doc);
  }

  @bindThis
  public generateTransferCode(): string {
    // Math.random は予測可能なため、暗号学的に乱数を生成する
    const code = randomBytes(16).toString('hex');

    this.doc.transferCode = code;
    this.save();

    return code;
  }

  @bindThis
  public transferMemory(code: string): boolean {
    const src = this.ai.repos.friends.findByTransferCode(code);

    if (src == null) return false;

    this.doc.name = src.name;
    this.doc.love = src.love;
    this.doc.married = src.married;
    this.doc.perModulesData = structuredClone(src.perModulesData);

    // 合言葉は使い捨て：転送元・転送先の双方で無効化する
    delete src.transferCode;
    delete this.doc.transferCode;
    this.ai.repos.friends.save(src);
    this.save();

    return true;
  }
}
