"""OpenAI-compatible chat transport. Configure the endpoint on the server."""
import json
import os
import time
from urllib.parse import urlsplit

import httpx
from dotenv import load_dotenv
from shared.handoff import ROOT


def extract(instructions, payload):
    load_dotenv(ROOT / '.env', override=False, interpolate=False)
    endpoint = os.getenv('AGENT1_BASE_URL', 'https://api.openai.com/v1').rstrip('/')
    location = urlsplit(endpoint)
    local = location.hostname in {'localhost', '127.0.0.1', '::1'}
    if location.scheme != 'https' and not (local and location.scheme == 'http'):
        raise ValueError('Use HTTPS or a loopback HTTP model server.')
    hosted = endpoint == 'https://api.openai.com/v1'
    key = os.getenv('AGENT1_API_KEY') or (os.getenv('OPENAI_API_KEY') if hosted else None)
    model = os.getenv('AGENT1_MODEL') or ('gpt-5.4-mini' if hosted else None)
    if not model or (hosted and not key):
        raise ValueError('Configure the Agent 1 model and credentials.')
    # A reply such as "0.08" directly follows the assistant turn that asked for ETH.
    # Keep the draft alongside the new message as data, separate from the quoted chat history.
    current_turn = {'message': payload['message'], 'draftSpec': payload['draftSpec']}
    body = {'model': model, 'messages': [
        {'role': 'system', 'content': instructions},
        *payload['history'],
        {'role': 'user', 'content': json.dumps(current_turn, ensure_ascii=False)}],
        'response_format': {'type': 'json_object'}}
    headers = {'Authorization': f'Bearer {key}'} if key else {}
    # A local model on one GPU can need minutes for a long contract: AGENT1_TIMEOUT_SECONDS.
    timeout = float(os.getenv('AGENT1_TIMEOUT_SECONDS') or 45)
    with httpx.Client(timeout=timeout, follow_redirects=False, trust_env=not local) as client:
        # One quick resend when the provider turns the request away before answering (rate limit,
        # overload, no connection); a slow answer is never resent.
        for last in (False, True):
            try:
                response = client.post(endpoint + '/chat/completions', headers=headers, json=body)
            except (httpx.ConnectError, httpx.ConnectTimeout):
                if last:
                    raise
                time.sleep(2)
                continue
            if response.status_code in (429, 500, 502, 503, 504) and not last \
                    and b'insufficient_quota' not in response.content:
                time.sleep(2)
                continue
            break
        # Modal answers 303 when a reply takes longer than 150 seconds (a model starting after a pause):
        # its Location waits for the same call's result. Only the same host, until the time limit.
        deadline = time.monotonic() + timeout
        while response.status_code == 303 and not hosted:
            target = httpx.URL(endpoint + '/chat/completions').join(response.headers.get('location') or '')
            if target.host != location.hostname or not response.headers.get('location'):
                raise RuntimeError('Agent 1 model server redirected the request elsewhere.')
            if time.monotonic() >= deadline:
                raise RuntimeError('Agent 1 model server was still starting when the wait ran out; try again in a minute.')
            response = client.get(target, headers=headers, timeout=max(1.0, deadline - time.monotonic()))
        if response.status_code != 200:
            reason = '' if hosted else ': ' + ' '.join(response.text[:300].split())
            raise RuntimeError(f'Agent 1 model returned HTTP {response.status_code}{reason}')
        choice = response.json()['choices'][0]
    if choice['finish_reason'] != 'stop':
        raise ValueError('Model did not finish the extraction.')
    record_call(model, body['messages'], choice['message']['content'])
    return json.loads(choice['message']['content'])


def record_call(model, messages, reply):
    """With AGENT1_RECORD set (fine-tuning data collection only), append the exact request and
    reply as one JSON line to that file. Off by default; the file may hold agreement text and
    must stay in data/private."""
    target = os.getenv('AGENT1_RECORD')
    if not target:
        return
    line = json.dumps({'time': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'model': model,
                       'messages': messages, 'reply': reply}, ensure_ascii=False) + '\n'
    os.makedirs(os.path.dirname(os.path.abspath(target)), exist_ok=True)
    with open(target, 'a', encoding='utf-8') as stream:
        try:
            import fcntl
            fcntl.flock(stream, fcntl.LOCK_EX)
        except ImportError:  # Windows: lines are only appended
            pass
        stream.write(line)
