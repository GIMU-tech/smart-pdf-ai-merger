'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '../../..');
const pdfPath = String.raw`D:\2026년 디자인\로티 선풍기(LLD-2540F)\(원본)로티 선풍기(LLD-2540F)_통합인쇄물.pdf`;
const pythonPath = String.raw`C:\Users\kkh53\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe`;

function loadEnv() {
  const envPath = path.join(repoRoot, '.env');
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match || process.env[match[1]]) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

function extractPageText() {
  const code = [
    'import json, sys',
    'from pypdf import PdfReader',
    'reader = PdfReader(sys.argv[1])',
    'print(json.dumps([page.extract_text() or "" for page in reader.pages], ensure_ascii=False))',
  ].join('; ');
  const result = spawnSync(pythonPath, ['-c', code, pdfPath], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    maxBuffer: 10 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(result.stderr || 'PDF text extraction failed');
  return JSON.parse(result.stdout);
}

async function main() {
  loadEnv();
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY is not configured');

  const pageTexts = extractPageText();
  const images = fs.readdirSync(__dirname)
    .filter(name => /^page-\d+\.jpg$/i.test(name))
    .sort()
    .map((name, index) => ({
      page: index + 1,
      name,
      base64: fs.readFileSync(path.join(__dirname, name)).toString('base64'),
    }));

  const pageText = pageTexts
    .map((text, index) => `\n===== PDF ${index + 1}페이지 추출 텍스트 =====\n${text}`)
    .join('\n');

  const instruction = [
    '당신은 한국어 제품 설명서와 포장 인쇄물의 전문 교정자입니다.',
    '첨부한 10개 이미지는 PDF 1~10페이지 순서이며, 추출 텍스트는 판독 보조 자료입니다.',
    '모든 페이지의 실제 화면을 독립적으로 확인하고 확실한 문제만 보고하세요.',
    '맞춤법, 띄어쓰기, 오탈자, 조사/어미, 누락되거나 뒤바뀐 글자, 영문 철자, 숫자·단위·모델명·전화번호·사양의 문서 내 불일치, 반복 문구의 불일치를 검사하세요.',
    '디자인상 자간, 줄바꿈, 표의 열 분리, 도면 치수선 때문에 생긴 공백을 띄어쓰기 오류로 판정하지 마세요.',
    'PDF 추출 과정에서 겹치거나 중복된 텍스트는 이미지에서 실제로 인쇄되어 있을 때만 문제로 보고하세요.',
    '띄어쓰기 수정은 공백만 달라야 합니다. 글자가 달라지면 맞춤법 또는 오탈자로 분류하세요.',
    '문맥상 둘 다 허용될 수 있거나 판독이 불확실하면 issues가 아니라 uncertain에 넣으세요.',
    '각 항목은 짧고 정확한 원문, 교정안, 페이지, 근거를 포함하세요. 존재하지 않는 문구를 만들지 마세요.',
    '한국어로 답하고 JSON 외의 텍스트는 출력하지 마세요.',
  ].join(' ');

  const schema = {
    type: 'object',
    additionalProperties: false,
    required: ['summary', 'issues', 'uncertain'],
    properties: {
      summary: { type: 'string' },
      issues: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['page', 'category', 'foundText', 'correctedText', 'reason', 'confidence'],
          properties: {
            page: { type: 'integer', minimum: 1, maximum: 10 },
            category: { type: 'string', enum: ['맞춤법', '띄어쓰기', '오탈자', '문법', '영문 표기', '정보 불일치', '시각적 문제'] },
            foundText: { type: 'string' },
            correctedText: { type: 'string' },
            reason: { type: 'string' },
            confidence: { type: 'number', minimum: 0, maximum: 1 },
          },
        },
      },
      uncertain: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['page', 'text', 'reason'],
          properties: {
            page: { type: 'integer', minimum: 1, maximum: 10 },
            text: { type: 'string' },
            reason: { type: 'string' },
          },
        },
      },
    },
  };
  const geminiSchema = JSON.parse(JSON.stringify(schema), (key, value) => (
    key === 'additionalProperties' ? undefined : value
  ));

  const body = {
    systemInstruction: { parts: [{ text: instruction }] },
    contents: [{ role: 'user', parts: [
      { text: `다음 PDF를 전체 검수하세요.${pageText}` },
      ...images.flatMap(image => [
        { text: `PDF ${image.page}페이지 이미지` },
        { inlineData: { mimeType: 'image/jpeg', data: image.base64 } },
      ]),
    ] }],
    generationConfig: {
      temperature: 0.1,
      maxOutputTokens: 16000,
      thinkingConfig: { thinkingBudget: 2048 },
      responseMimeType: 'application/json',
      responseSchema: geminiSchema,
    },
  };

  const model = 'gemini-2.5-flash';
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Gemini ${response.status}: ${(await response.text()).slice(0, 1000)}`);
  const data = await response.json();
  const text = data.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('');
  if (!text) throw new Error(`Gemini returned no text: ${JSON.stringify(data).slice(0, 1000)}`);
  fs.writeFileSync(path.join(__dirname, 'gemini-2.5-flash-raw.txt'), text, 'utf8');
  fs.writeFileSync(path.join(__dirname, 'gemini-2.5-flash-response-meta.json'), `${JSON.stringify({
    finishReason: data.candidates?.[0]?.finishReason,
    finishMessage: data.candidates?.[0]?.finishMessage,
    usageMetadata: data.usageMetadata,
  }, null, 2)}\n`, 'utf8');
  const parsed = JSON.parse(text);
  fs.writeFileSync(path.join(__dirname, 'gemini-2.5-flash-result.json'), `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    model,
    pages: images.length,
    issueCount: parsed.issues?.length || 0,
    uncertainCount: parsed.uncertain?.length || 0,
    usageMetadata: data.usageMetadata,
  }, null, 2));
}

main().catch(error => {
  console.error(error.message);
  process.exit(1);
});
