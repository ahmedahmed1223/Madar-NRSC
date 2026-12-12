# Offline rehearsal helper. The only textual input is one bounded JSON array over stdin.
import hashlib
import json
from pathlib import Path
import sys

root = Path(sys.argv[1]).resolve(strict=True)
# Xenova/multilingual-e5-small at 761b726dd34fb83930e26aab4e9ac3899aa1fa78
for filename, digest in (
    ('tokenizer.json', '0b44a9d7b51c3c62626640cda0e2c2f70fdacdc25bbbd68038369d14ebdf4c39'),
    ('model_int8.onnx', '4d24e2bc01a447951524466ef533e52944bf48509e6552810bcee1a2711cb02c'),
):
    with (root / filename).open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != digest:
            raise ValueError('E5 artifact mismatch')

sys.path.insert(0, str(root / 'python'))
import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

texts = json.loads(sys.stdin.buffer.read(65536))
if not isinstance(texts, list) or not 3 <= len(texts) <= 31 or any(not isinstance(t, str) or len(t) > 400 for t in texts):
    raise ValueError('invalid batch')
tokenizer = Tokenizer.from_file(str(root / 'tokenizer.json'))
tokenizer.enable_truncation(max_length=512)
tokenizer.enable_padding(pad_id=1, pad_token='<pad>')
batch = tokenizer.encode_batch(['query: ' + texts[0]] + ['passage: ' + t for t in texts[1:]])
inputs = {
    'input_ids': np.asarray([item.ids for item in batch], dtype=np.int64),
    'attention_mask': np.asarray([item.attention_mask for item in batch], dtype=np.int64),
    'token_type_ids': np.asarray([item.type_ids for item in batch], dtype=np.int64),
}
options = ort.SessionOptions()
options.intra_op_num_threads = 2
options.inter_op_num_threads = 1
session = ort.InferenceSession(str(root / 'model_int8.onnx'), options, providers=['CPUExecutionProvider'])
hidden = session.run(None, {item.name: inputs[item.name] for item in session.get_inputs()})[0]
mask = inputs['attention_mask'][:, :, None]
vectors = (hidden * mask).sum(axis=1) / mask.sum(axis=1)
vectors /= np.linalg.norm(vectors, axis=1, keepdims=True)
if vectors.shape != (len(texts), 384) or not np.isfinite(vectors).all():
    raise ValueError('E5 vector mismatch')
print(json.dumps(vectors.tolist(), allow_nan=False))
