import got from 'got';
import { createRequire } from 'module';
import { InstallerResult } from '@/ai.js';
import config from '@/config/index.js';
import { bindThis } from '@/decorators.js';
import Module from '@/module.js';
import { isNewerVersion } from '@/utils/version.js';

const require = createRequire(import.meta.url);
const pkg = require('../../../package.json');

type GitHubRelease = {
  tag_name: string;
  html_url: string;
};

export default class UpdateCheckerModule extends Module {
  public readonly name = 'update-checker';

  @bindThis
  public install(): InstallerResult | false {
    if (!config.updateChecker?.enabled) {
      return false;
    }

    this.log('Update checker is enabled.');

    // 更新確認は再起動後に失われても問題ないため、永続タイマーではなく
    // プロセス内タイマーを使う。永続タイマーだと再起動ごとに独立した
    // スケジュールが残り、起動回数に比例して通知チェーンが増えていく。
    this.later(60 * 1000, () => this.check());
    this.every((config.updateChecker?.intervalMinutes ?? 60) * 60 * 1000, () =>
      this.check()
    );

    return {};
  }

  @bindThis
  private async check() {
    this.log('Checking for updates...');

    const repo = config.updateChecker?.repository;
    if (!repo) {
      this.log('Repository is not configured.');
      return;
    }

    try {
      const release = await got(
        `https://api.github.com/repos/${repo}/releases/latest`,
        {
          timeout: { request: 10_000 },
          headers: {
            'User-Agent': 'ai-update-checker (misskey bot version check)',
          },
        }
      ).json<GitHubRelease>();
      const latestVersion = release.tag_name.replace(/^v/, '');
      const currentVersion = pkg._v;

      this.log(
        `Latest version: ${latestVersion}, Current version: ${currentVersion}`
      );

      if (isNewerVersion(latestVersion, currentVersion)) {
        this.log(`New version found: ${latestVersion}`);
        const master = config.master;
        if (master) {
          this.ai.post({
            text: `@${master} 新しいバージョン **${latestVersion}** がリリースされました！🎉\n[リリースノート](${release.html_url})\n\n現在のバージョンは ${currentVersion} です。`,
            visibility: 'home',
          });
        }
      }
    } catch (error) {
      this.log('Failed to fetch release info.');
      console.error(error);
    }
  }
}
