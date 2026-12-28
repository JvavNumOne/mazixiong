// Run the native decoder outside the API process. No project data, URLs or
// account credentials enter the model process, only mono 16 kHz float samples.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

const dir = process.argv[2];
const { OfflineRecognizer } = createRequire(join(dir, 'package.json'))('sherpa-onnx-node');
const bytes = readFileSync(0);
const samples = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
if (!samples.length || samples.length > 16000 * 61) throw Error('Invalid PCM length');
const engine = new OfflineRecognizer({
  featConfig: { sampleRate: 16000, featureDim: 80 },
  modelConfig: {
    senseVoice: { model: join(dir, 'model.int8.onnx'), language: 'zh', useInverseTextNormalization: 0 },
    tokens: join(dir, 'tokens.txt'), numThreads: 2, provider: 'cpu', debug: 0,
  },
});
const stream = engine.createStream();
stream.acceptWaveform({ samples, sampleRate: 16000 });
engine.decode(stream);
const result = engine.getResult(stream);
process.stdout.write(JSON.stringify({ tokens: result.tokens, times: result.timestamps }));
