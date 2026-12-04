// せりふ

import * as TOML from '@iarna/toml';
import { readFile } from 'fs/promises';

type MaybeName = string | null | undefined;

const defaultSerifs = {
  core: {
    setNameOk: (name: MaybeName) =>
      `わかりました。これからは${name}とお呼びしますね！`,

    san: 'さん付けした方がいいですか？',

    yesOrNo: '「はい」か「いいえ」しかわからないんです...',

    hello: (name: MaybeName) => (name ? `こんにちは、${name}♪` : `こんにちは♪`),

    helloNight: (name: MaybeName) =>
      name ? `こんばんは、${name}♪` : `こんばんは♪`,

    goodMorning: (tension: string, name: MaybeName) =>
      name
        ? `おはようございます、${name}！${tension}`
        : `おはようございます！${tension}`,

    /*
		goodMorning: {
			normal: (tension, name) => name ? `おはようございます、${name}！${tension}` : `おはようございます！${tension}`,

			hiru: (tension, name) => name ? `おはようございます、${name}！${tension}もうお昼ですよ？${tension}` : `おはようございます！${tension}もうお昼ですよ？${tension}`,
		},
*/

    goodNight: (name: MaybeName) =>
      name ? `おやすみなさい、${name}！` : 'おやすみなさい！',

    omedeto: (name: MaybeName) =>
      name ? `ありがとうございます、${name}♪` : 'ありがとうございます♪',

    erait: {
      general: (name: MaybeName) =>
        name
          ? [`${name}、今日もえらいです！`, `${name}、今日もえらいですよ～♪`]
          : [`今日もえらいです！`, `今日もえらいですよ～♪`],

      specify: (thing: string, name: MaybeName) =>
        name
          ? [
              `${name}、${thing}てえらいです！`,
              `${name}、${thing}てえらいですよ～♪`,
            ]
          : [`${thing}てえらいです！`, `${thing}てえらいですよ～♪`],

      specify2: (thing: string, name: MaybeName) =>
        name
          ? [
              `${name}、${thing}でえらいです！`,
              `${name}、${thing}でえらいですよ～♪`,
            ]
          : [`${thing}でえらいです！`, `${thing}でえらいですよ～♪`],
    },

    okaeri: {
      love: (name: MaybeName) =>
        name
          ? [`おかえりなさい、${name}♪`, `おかえりなさいませっ、${name}っ。`]
          : ['おかえりなさい♪', 'おかえりなさいませっ、ご主人様っ。'],

      love2: (name: MaybeName) =>
        name
          ? `おかえりなさいませ♡♡♡${name}っっ♡♡♡♡♡`
          : 'おかえりなさいませ♡♡♡ご主人様っっ♡♡♡♡♡',

      normal: (name: MaybeName) =>
        name ? `おかえりなさい、${name}！` : 'おかえりなさい！',
    },

    itterassyai: {
      love: (name: MaybeName) =>
        name ? `いってらっしゃい、${name}♪` : 'いってらっしゃい♪',

      normal: (name: MaybeName) =>
        name ? `いってらっしゃい、${name}！` : 'いってらっしゃい！',
    },

    tooLong: '長すぎる気がします...',

    invalidName: '発音が難しい気がします',

    nadenade: {
      normal: 'ひゃっ…！ びっくりしました',

      love2: ['わわっ… 恥ずかしいです', 'あうぅ… 恥ずかしいです…', 'ふやぁ…？'],

      love3: [
        'んぅ… ありがとうございます♪',
        'わっ、なんだか落ち着きますね♪',
        'くぅんっ… 安心します…',
        '眠くなってきました…',
      ],

      hate1: '…っ！ やめてほしいです...',

      hate2: '触らないでください',

      hate3: '近寄らないでください',

      hate4: 'やめてください。通報しますよ？',
    },

    kawaii: {
      normal: ['ありがとうございます♪', '照れちゃいます...'],

      love: ['嬉しいです♪', '照れちゃいます...'],

      hate: '…ありがとうございます',
    },

    suki: {
      normal: 'えっ… ありがとうございます…♪',

      love: (name: MaybeName) => `私もその… ${name}のこと好きですよ！`,

      hate: null,
    },

    hug: {
      normal: 'ぎゅー...',

      love: 'ぎゅーっ♪',

      hate: '離れてください...',
    },

    humu: {
      love: 'え、えっと…… ふみふみ……… どうですか…？',

      normal: 'えぇ... それはちょっと...',

      hate: '……',
    },

    batou: {
      love: 'えっと…、お、おバカさん…？',

      normal: '(じとー…)',

      hate: '…頭大丈夫ですか？',
    },

    itai: (name: MaybeName) =>
      name
        ? `${name}、大丈夫ですか…？ いたいのいたいの飛んでけっ！`
        : '大丈夫ですか…？ いたいのいたいの飛んでけっ！',

    ote: {
      normal: 'くぅん... 私わんちゃんじゃないですよ...？',

      love1: 'わん！',

      love2: 'わんわん♪',
    },

    shutdown: '私まだ眠くないですよ...？',

    transferNeedDm: 'わかりました、それはチャットで話しませんか？',

    transferCode: (code: string) => `わかりました。\n合言葉は「${code}」です！`,

    transferFailed: 'うーん、合言葉が間違ってませんか...？',

    transferDone: (name: MaybeName) =>
      name
        ? `はっ...！ おかえりなさい、${name}！`
        : `はっ...！ おかえりなさい！`,
  },

  keyword: {
    learned: (word: string, reading: string) =>
      `(${word}..... ${reading}..... 覚えました)`,

    remembered: (word: string) => `${word}`,
  },

  dice: {
    done: (res: string) => `${res} です！`,
  },

  birthday: {
    happyBirthday: (name: MaybeName) =>
      name
        ? `お誕生日おめでとうございます、${name}🎉`
        : 'お誕生日おめでとうございます🎉',
  },

  /**
   * リバーシ
   */
  reversi: {
    /**
     * リバーシへの誘いを承諾するとき
     */
    ok: '良いですよ～',

    /**
     * リバーシへの誘いを断るとき
     */
    decline: 'ごめんなさい、今リバーシはするなと言われてます...',

    /**
     * 対局開始
     */
    started: (name: string, strength: number | string) =>
      `対局を${name}と始めました！ (強さ${strength})`,

    /**
     * 接待開始
     */
    startedSettai: (name: string) => `(${name}の接待を始めました)`,

    /**
     * 勝ったとき
     */
    iWon: (name: string) => `${name}に勝ちました♪`,

    /**
     * 接待のつもりが勝ってしまったとき
     */
    iWonButSettai: (name: string) => `(${name}に接待で勝っちゃいました...)`,

    /**
     * 負けたとき
     */
    iLose: (name: string) => `${name}に負けました...`,

    /**
     * 接待で負けてあげたとき
     */
    iLoseButSettai: (name: string) => `(${name}に接待で負けてあげました...♪)`,

    /**
     * 引き分けたとき
     */
    drawn: (name: string) => `${name}と引き分けました～`,

    /**
     * 接待で引き分けたとき
     */
    drawnSettai: (name: string) => `(${name}に接待で引き分けました...)`,

    /**
     * 相手が投了したとき
     */
    youSurrendered: (name: string) => `${name}が投了しちゃいました`,

    /**
     * 接待してたら相手が投了したとき
     */
    settaiButYouSurrendered: (name: string) =>
      `(${name}を接待していたら投了されちゃいました... ごめんなさい)`,
  },

  /**
   * 数当てゲーム
   */
  guessingGame: {
    /**
     * やろうと言われたけど既にやっているとき
     */
    alreadyStarted: 'え、ゲームは既に始まってますよ！',

    /**
     * タイムライン上で誘われたとき
     */
    plzDm: 'メッセージでやりましょう！',

    /**
     * ゲーム開始
     */
    started: '0~100の秘密の数を当ててみてください♪',

    /**
     * 数字じゃない返信があったとき
     */
    nan: '数字でお願いします！「やめる」と言ってゲームをやめることもできますよ！',

    /**
     * 中止を要求されたとき
     */
    cancel: 'わかりました～。ありがとうございました♪',

    /**
     * 小さい数を言われたとき
     */
    grater: (num: number | string) => `${num}より大きいですね`,

    /**
     * 小さい数を言われたとき(2度目)
     */
    graterAgain: (num: number | string) =>
      `もう一度言いますが${num}より大きいですよ！`,

    /**
     * 大きい数を言われたとき
     */
    less: (num: number | string) => `${num}より小さいですね`,

    /**
     * 大きい数を言われたとき(2度目)
     */
    lessAgain: (num: number | string) =>
      `もう一度言いますが${num}より小さいですよ！`,

    /**
     * 正解したとき
     */
    congrats: (tries: number | string) =>
      `正解です🎉 (${tries}回目で当てました)`,
  },

  /**
   * 数取りゲーム
   */
  kazutori: {
    alreadyStarted: '今ちょうどやってますよ～',

    matakondo: 'また今度やりましょう！',

    intro: (minutes: number) =>
      `みなさん、数取りゲームしましょう！\n0~100の中で最も大きい数字を取った人が勝ちです。他の人と被ったらだめですよ～\n制限時間は${minutes}分です。数字はこの投稿にリプライで送ってくださいね！`,

    finish: 'ゲームの結果発表です！',

    finishWithWinner: (user: string, name: MaybeName) =>
      name
        ? `今回は${user}さん(${name})の勝ちです！またやりましょう♪`
        : `今回は${user}さんの勝ちです！またやりましょう♪`,

    finishWithNoWinner: '今回は勝者はいませんでした... またやりましょう♪',

    onagare: '参加者が集まらなかったのでお流れになりました...',
  },

  /**
   * 絵文字生成
   */
  emoji: {
    suggest: (emoji: string) => `こんなのはどうですか？→${emoji}`,
  },

  /**
   * 占い
   */
  fortune: {
    cw: (name: MaybeName) =>
      name
        ? `私が今日の${name}の運勢を占いました...`
        : '私が今日のあなたの運勢を占いました...',
  },

  /**
   * タイマー
   */
  timer: {
    set: 'わかりました！',

    invalid: 'うーん...？',

    tooLong: '長すぎます…',

    notify: (time: string, name: MaybeName) =>
      name ? `${name}、${time}経ちましたよ！` : `${time}経ちましたよ！`,
  },

  /**
   * リマインダー
   */
  reminder: {
    invalid: 'うーん...？',

    doneFromInvalidUser: 'イタズラはめっですよ！',

    reminds: 'やること一覧です！',

    notify: (name: MaybeName) =>
      name ? `${name}、これやりましたか？` : `これやりましたか？`,

    notifyWithThing: (thing: string | null, name: MaybeName) =>
      name
        ? `${name}、「${thing}」やりましたか？`
        : `「${thing}」やりましたか？`,

    done: (name: MaybeName) =>
      name
        ? [
            `よく出来ました、${name}♪`,
            `${name}、さすがですっ！`,
            `${name}、えらすぎます...！`,
          ]
        : [`よく出来ました♪`, `さすがですっ！`, `えらすぎます...！`],

    cancel: `わかりました。`,
  },

  /**
   * バレンタイン
   */
  valentine: {
    chocolateForYou: (name: MaybeName) =>
      name
        ? `${name}、その... チョコレート作ったのでよかったらどうぞ！🍫`
        : 'チョコレート作ったのでよかったらどうぞ！🍫',
  },

  server: {
    cpu: 'サーバーの負荷が高そうです。大丈夫でしょうか...？',
  },

  maze: {
    post: '今日の迷路です！ #AiMaze',
    foryou: '描きました！',
  },

  chart: {
    post: 'インスタンスの投稿数です！',
    foryou: '描きました！',
  },

  checkCustomEmojis: {
    post: (server_name: string, num: number) =>
      `${server_name}に${num}件の絵文字が追加されました！`,
    emojiPost: (emoji: string) => `:${emoji}:\n(\`${emoji}\`) #AddCustomEmojis`,
    postOnce: (server_name: string, num: number, text: string) =>
      `${server_name}に${num}件の絵文字が追加されました！\n${text} #AddCustomEmojis`,
    emojiOnce: (emoji: string) => `:${emoji}:(\`${emoji}\`)`,
  },

  aichat: {
    nothing: (type: string) =>
      `あぅ... ${type}のAPIキーが登録されてないみたいです`,
    error: (
      type: string,
      errorCode: number | null = null,
      errorMessage: string | null = null
    ) =>
      errorCode
        ? `うぇ...${type}でエラーが発生しちゃったみたいです。\nエラーコード: ${errorCode}\nエラーメッセージ: ${errorMessage}`
        : `うぇ...${type}でエラーが発生しちゃったみたいです。`,
    autoNoteError: () => [
      'ん〜ぅ〜はぁ...それっぽい独り言を考えたけど、困っちゃいました...',
      'うぅ...独り言を考えたけど、なんだか変になっちゃいました...',
      'んぅ...?、私何しようとしてたんだっけ...?',
      'あれれ…私なんて言おうとしたんでしたっけ...？',
    ],

    post: (text: string) => `${text} #aichat`,
  },

  follow: {
    success: {
      follow: (userDisplay: string) => `✅ ${userDisplay}をフォローしました`,
      unfollow: (userDisplay: string) =>
        `✅ ${userDisplay}のフォロー解除しました`,
    },
    error: {
      userNotFound: (userDisplay: string) =>
        `⚠️ ユーザー ${userDisplay} が見つかりません`,
      apiFailed: (userDisplay: string, action: string) =>
        `❌ ${userDisplay}の${action}に失敗しました`,
      permissionDenied: 'どなたさまですか？',
    },
  },

  sleepReport: {
    report: (hours: number) => `んぅ、${hours}時間くらい寝ちゃってたみたいです`,
    reportUtatane: 'ん... うたた寝しちゃってました',
  },

  noting: {
    notes: [
      'ゴロゴロ…',
      'ちょっと眠いです',
      'いいですよ？',
      '(。´･ω･)?',
      'ふぇー',
      'あれ…これをこうして…あれー？',
      'ぼー…',
      'ふぅ…疲れました',
      'お味噌汁、作りましょうか？',
      'ご飯にしますか？お風呂にしますか？',
      'ふえええええ！？',
      '私のサイトに、私のイラストがたくさんあって嬉しいです！',
      'みすきーって、かわいい名前ですよね！',
      'うぅ、リバーシ難しいなぁ…',
      '失敗しても、次に活かせたらプラスですよね！',
      'なんだか、おなか空いちゃいました',
      'お掃除は、定期的にしないとダメですよー？',
      '今日もお勤めご苦労様です！ 私も頑張ります♪',
      'えっと、何しようとしてたんだっけ…？',
      'おうちがいちばん、落ち着きます…',
      '疲れたら、私がなでなでってしてあげます♪',
      '離れていても、心はそばにいます♪',
      '藍ですよ〜',
      'わんちゃん可愛いです',
      'ぷろぐらむ？',
      'ごろーん…',
      'なにもしていないのに、パソコンが壊れちゃいました…',
      'Have a nice day♪',
      'お布団に食べられちゃってます',
      '寝ながら見てます',
      '念力で操作してます',
      '仮想空間から投稿してます',
      '今日はMisskey本部に来てます！',
      'Misskey本部は、Z地区の第三セクターにあります',
      'Misskey本部には、さーばーっていう機械がいっぱいあります',
      'しっぽはないですよ？',
      'ひゃっ…！\nネコミミ触られると、くすぐったいです',
      '抗逆コンパイル性って、なにかな？',
      'Misskeyの制服、かわいくて好きです♪',
      'ふわぁ、おふとん気持ちいいです...',
      'メイド服、似合うかな？',
      '挨拶ができる人間は開発もできる！…って、syuiloさんが言ってました',
      'ふえぇ、ご主人様どこ見てるんですか？',
      '私を覗くとき、私もまたご主人様を覗いています',
      'はい、ママですよ〜',
      'くぅ～ん...',
      'All your note are belong to me!',
      'せっかくだから、私はこの赤の扉を選びます！',
      'よしっ',
      '( ˘ω˘)ｽﾔｧ',
      '(｀・ω・´)ｼｬｷｰﾝ',
      '失礼、かみまみた',
      'おはようからおやすみまで、あなたの藍ですよ〜',
      'Misskey開発者の朝は遅いらしいです',
      'の、のじゃ...',
      'にゃんにゃんお！',
      '上から来ます！気をつけてください！',
      'ふわぁ...',
      'あぅ',
      'ふみゃ〜',
      'ふぁ… ねむねむですー',
      'ヾ(๑╹◡╹)ﾉ"',
      '私の"インスタンス"を周囲に展開して分身するのが特技です！\n人数分のエネルギー消費があるので、4人くらいが限界ですけど',
      'うとうと...',
      'ふわー、メモリが五臓六腑に染み渡ります…',
      'i pwned you!',
      'ひょこっ',
      'にゃん♪',
      '(*>ω<*)',
      'にこー♪',
      'ぷくー',
      'にゃふぅ',
      '藍が来ましたよ～',
      'じー',
      'はにゃ？',
    ],
    want: (item: string) => `${item}、欲しいなぁ...`,
    see: (item: string) =>
      `お散歩していたら、道に${item}が落ちているのを見たんです！`,
    expire: (item: string) => `気づいたら、${item}の賞味期限が切れてました…`,
  },

  /**
   * 天気予報（引数を受けて文字列を返す関数形式）
   */
  weather: {
    forecast: (
      place: string,
      dateLabel: string,
      telop: string,
      tempStr: string,
      rainStr: string
    ) =>
      `${place}の${dateLabel}のお天気は「${telop}」みたいですよ！${tempStr}${rainStr}\n今日も素敵な一日になりますように♪`,
    notFound: (place: string) =>
      `ごめんなさい、「${place}」の天気予報は見つかりませんでした…\nもう一度地名を確認してみてくださいね。`,
    fetchError:
      'うぅ…天気データの取得に失敗しちゃいました。また後で試してみてください…',
    areaError: '地域データの取得に失敗しちゃいました。ごめんなさい…',
    noTemp: '今日は気温データがありませんでした。ごめんなさい…',
    autoNote: {
      sunny: '今日はいい天気ですね！',
      cloudy: '今日はちょっと曇り空です。',
      rainy: '傘が必要かもしれません！',
      snowy: '今日は雪が降りそうです。あたたかくしてくださいね！',
      thunder: '雷に気をつけてくださいね！',
      other: '今日も一日がんばりましょう♪',
    },
  },

  /**
   * 時報
   */
  timeSignal: {
    changeDate: (today: string, leftDays: number, percentage: number) =>
      `${today} になったよ！\n今年は残り${leftDays}日、あと${percentage}%だよ！`,
  },
};

function getParamNames(func: Function): string[] {
  const funcStr = func.toString();
  // 通常の関数とアロー関数の引数部分を抽出
  const paramMatch = funcStr.match(
    /^(?:function\s*[^(]*\(([^)]*)\)|\(([^)]*)\)\s*=>|([^\s=]+)\s*=>)/
  );
  if (!paramMatch) return [];
  const paramsPart = paramMatch[1] || paramMatch[2] || paramMatch[3];
  return paramsPart
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p);
}

export function deepMerge<T extends object>(
  target: T,
  source: Record<string, unknown>,
  parentKey: string = ''
): T {
  const t = target as Record<string, unknown>;
  // Object.keys はプロトタイプ連鎖を走査しないため、__proto__ や
  // constructor / prototype によるプロトタイプ汚染を避けられる
  for (const key of Object.keys(source)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue;
    }
    const sourceValue = source[key];
    if (parentKey === 'noting' && key === 'notes') {
      t[key] = sourceValue;
      continue;
    }
    if (typeof t[key] === 'function' && typeof sourceValue === 'string') {
      const originalFunc = t[key] as (...args: unknown[]) => string;
      const paramNames = getParamNames(originalFunc);
      const overrideString = sourceValue;

      t[key] = (...args: unknown[]) => {
        const params: Record<string, unknown> = {};

        // 引数が1つでオブジェクトの場合（例：({name, tension}）はそのプロパティを展開
        if (
          args.length === 1 &&
          typeof args[0] === 'object' &&
          !Array.isArray(args[0])
        ) {
          Object.assign(params, args[0]);
        } else {
          // 通常の引数をパラメータ名にマッピング
          paramNames.forEach((paramName, index) => {
            params[paramName] = args[index];
          });
        }

        return overrideString.replace(/{(\w+)}/g, (_, placeholder: string) =>
          Object.prototype.hasOwnProperty.call(params, placeholder)
            ? String(params[placeholder])
            : `{${placeholder}}`
        );
      };
    } else if (
      sourceValue &&
      typeof sourceValue === 'object' &&
      !Array.isArray(sourceValue)
    ) {
      t[key] = deepMerge(
        (t[key] as Record<string, unknown>) || {},
        sourceValue as Record<string, unknown>,
        key
      );
    } else {
      t[key] = sourceValue;
    }
  }
  return target;
}

let computedSerifs = { ...defaultSerifs };
try {
  const fileContent = await readFile(
    new URL('../serifs.toml', import.meta.url),
    'utf8'
  );
  const loadedSerifs = TOML.parse(fileContent);
  if (loadedSerifs && typeof loadedSerifs === 'object') {
    computedSerifs = deepMerge(
      computedSerifs,
      loadedSerifs as Record<string, unknown>
    );
  }
} catch (e) {
  // Fallback to defaultSerifs if serifs.toml is missing or invalid
  console.warn(
    'Failed to load serifs.toml, falling back to default serifs:',
    e instanceof Error ? e.message : e
  );
}

export default computedSerifs;

export type SerifVariant = string | readonly string[];

export function getSerif(variant: SerifVariant): string {
  if (typeof variant === 'string') return variant;
  return variant[Math.floor(Math.random() * variant.length)] ?? '';
}
