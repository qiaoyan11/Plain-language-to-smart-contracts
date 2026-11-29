"""A small OpenAI-compatible /v1/chat/completions server for one local model, with or without the
LoRA adapter. Agent 2 calls it through AGENT2_BASE_URL. Loopback only; one request at a time.

The server does not enforce the JSON schema. The base model and the fine-tuned model get the same
treatment: Agent 2's own parser accepts or rejects the reply.
Usage: python -m finetune.serve --base Qwen/Qwen2.5-Coder-7B-Instruct [--adapter checkpoints/agent2-7b]
           --name escrow-coder-ft --port 8001
"""
import argparse
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--base', required=True)
    parser.add_argument('--adapter')
    parser.add_argument('--name', required=True, help='model name that requests must use')
    parser.add_argument('--port', type=int, default=8001)
    parser.add_argument('--no-4bit', action='store_true')
    args = parser.parse_args()

    import torch
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig

    tokenizer = AutoTokenizer.from_pretrained(args.adapter or args.base)
    quant = None if args.no_4bit else BitsAndBytesConfig(
        load_in_4bit=True, bnb_4bit_quant_type='nf4', bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True)
    model = AutoModelForCausalLM.from_pretrained(args.base, quantization_config=quant, device_map='auto',
                                                 torch_dtype=torch.bfloat16)
    if args.adapter:
        from peft import PeftModel
        model = PeftModel.from_pretrained(model, args.adapter)
    model.eval()
    lock = threading.Lock()

    def complete(body):
        prompt = tokenizer.apply_chat_template(body['messages'], tokenize=False, add_generation_prompt=True)
        inputs = tokenizer(prompt, return_tensors='pt', add_special_tokens=False).to(model.device)
        limit = min(int(body.get('max_tokens') or 4096), 6144)
        with lock, torch.no_grad():
            output = model.generate(**inputs, max_new_tokens=limit, do_sample=False, pad_token_id=tokenizer.eos_token_id)
        new = output[0][inputs['input_ids'].shape[1]:]
        stopped = len(new) < limit
        return {'id': f'local-{int(time.time() * 1000)}', 'object': 'chat.completion', 'model': args.name,
                'choices': [{'index': 0, 'finish_reason': 'stop' if stopped else 'length',
                             'message': {'role': 'assistant', 'content': tokenizer.decode(new, skip_special_tokens=True)}}],
                'usage': {'input_tokens': int(inputs['input_ids'].shape[1]), 'output_tokens': int(len(new)),
                          'total_tokens': int(inputs['input_ids'].shape[1] + len(new))}}

    class Handler(BaseHTTPRequestHandler):
        def reply(self, status, data):
            raw = json.dumps(data).encode()
            self.send_response(status)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_POST(self):
            if self.path != '/v1/chat/completions':
                return self.reply(404, {'error': 'unknown path'})
            try:
                body = json.loads(self.rfile.read(int(self.headers.get('Content-Length', 0))))
                if body.get('model') != args.name:
                    return self.reply(400, {'error': f'this server only serves {args.name}'})
                self.reply(200, complete(body))
            except Exception as error:
                self.reply(500, {'error': type(error).__name__})

        def log_message(self, *_):
            pass

    print(f'serving {args.name} at http://127.0.0.1:{args.port}/v1', flush=True)
    ThreadingHTTPServer(('127.0.0.1', args.port), Handler).serve_forever()


if __name__ == '__main__':
    main()
