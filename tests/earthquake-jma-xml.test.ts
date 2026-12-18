import { describe, expect, it } from 'vitest';
import {
  formatJmaXmlSupplementMessage,
  isJmaXmlSupplementalReport,
  parseJmaXmlFeed,
  parseJmaXmlReport,
} from '../src/modules/earthquake_warning/jma_xml.js';

const feedXml = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <title>長周期地震動に関する観測情報</title>
    <id>https://example.test/20261129125401_0_VXSE61_270000.xml</id>
    <updated>2026-11-29T12:54:01Z</updated>
    <link type="application/xml" href="https://example.test/20261129125401_0_VXSE61_270000.xml"/>
  </entry>
</feed>`;

const reportXml = `<?xml version="1.0" encoding="UTF-8"?>
<Report xmlns="http://xml.kishou.go.jp/jmaxml1/">
<Control><Title>長周期地震動に関する観測情報</Title><DateTime>2026-11-29T12:54:01Z</DateTime><Status>通常</Status></Control>
<Head><ReportDateTime>2026-11-29T21:54:00+09:00</ReportDateTime><EventID>20261129215007</EventID><InfoType>発表</InfoType><Serial>1</Serial><Headline><Text>長周期地震動を観測しました。</Text></Headline></Head>
<Body>
<Earthquake><OriginTime>2026-11-29T21:50:00+09:00</OriginTime><Hypocenter><Area><Name>天草灘</Name></Area></Hypocenter><Magnitude>3.8</Magnitude></Earthquake>
<Intensity><Observation><MaxLgInt>2</MaxLgInt><Pref><Name>鹿児島県</Name><MaxLgInt>2</MaxLgInt><Area><Name>鹿児島県薩摩</Name><MaxLgInt>2</MaxLgInt></Area></Pref></Observation></Intensity>
<Comments><ForecastComment><Text>この地震による津波の心配はありません。</Text></ForecastComment></Comments>
</Body>
</Report>`;

describe('JMA XML parser', () => {
  it('parses Atom entries and supplemental long-period reports', () => {
    const [entry] = parseJmaXmlFeed(feedXml);
    expect(entry.product).toBe('VXSE61');

    const report = parseJmaXmlReport(reportXml, entry);
    expect(report.eventId).toBe('20261129215007');
    expect(report.hypocenterName).toBe('天草灘');
    expect(report.maxLongPeriod).toBe('2');
    expect(report.longPeriodAreas).toContain('鹿児島県: 長周期地震動階級2');
    expect(isJmaXmlSupplementalReport(report)).toBe(true);

    const text = formatJmaXmlSupplementMessage(report);
    expect(text).toContain('最大長周期地震動階級');
    expect(text).toContain('鹿児島県薩摩: 長周期地震動階級2');
    expect(text).toContain('【地震情報】気象庁XML補足');
    expect(text).not.toContain('公式XML補足');
    expect(text).toContain(
      '出典：気象庁防災情報XML（加工して表示 / 非公式Bot）'
    );
    expect(text).not.toContain('情報源:');
  });
  it('does not treat training or test reports as real earthquake information', () => {
    const [entry] = parseJmaXmlFeed(feedXml);
    const trainingXml = reportXml.replace(
      '<Status>通常</Status>',
      '<Status>訓練</Status>'
    );
    const report = parseJmaXmlReport(trainingXml, entry);

    expect(isJmaXmlSupplementalReport(report)).toBe(false);
  });
});
