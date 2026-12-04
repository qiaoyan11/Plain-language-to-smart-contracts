"""One bounded model call: the hosted Responses API, or an OpenAI-compatible server set by
AGENT2_BASE_URL (for a locally served fine-tuned model). No SDK retries or model-chosen destinations.

A request the provider turned away before generating anything (rate limit, overload, gateway
error, no connection) is sent again, at most twice, and every request is counted in apiCalls. A
read timeout or an incomplete response is never resent: the model may already have produced and
billed an answer, and one call must stay one generation attempt."""
import json
import os
import time
import httpx
from dotenv import load_dotenv
from shared.handoff import ROOT
from shared.local_model import as_responses, chat_request, configured

DEFAULT_MODEL = 'gpt-5.4-mini-2026-03-17'
ALLOWED_MODELS = {DEFAULT_MODEL, 'gpt-5.4-mini'}
OUTPUT_SCHEMA = {'type': 'object', 'properties': {'source': {'type': 'string'}},
                 'required': ['source'], 'additionalProperties': False}


class ModelError(RuntimeError):
    pass


def read_output(data):
    if data.get('status') != 'completed':
        raise ModelError('MODEL_INCOMPLETE: response did not finish (not resent).')
    parts = [part for item in data.get('output', []) if item.get('type') == 'message'
             for part in item.get('content', [])]
    if any(part.get('type') == 'refusal' for part in parts):
        raise ModelError('MODEL_REFUSAL: no contract returned.')
    text = ''.join(part.get('text', '') for part in parts if part.get('type') == 'output_text')
    try:
        output = json.loads(text)
    except (ValueError, TypeError):
        raise ModelError('MODEL_FORMAT: output is not JSON.') from None
    if not isinstance(output, dict) or set(output) != {'source'} or not isinstance(output['source'], str) or not output['source'].strip():
        raise ModelError('MODEL_FORMAT: expected only a nonempty source string.')
    if len(output['source'].encode()) > 128 * 1024:
        raise ModelError('MODEL_SIZE: source exceeds 128 KiB.')
    return output['source']


def local_server():
    """The configured OpenAI-compatible server, or None for the hosted default."""
    load_dotenv(ROOT / '.env', override=False, interpolate=False)
    try:
        return configured('AGENT2')
    except ValueError as error:
        raise ModelError(f'MODEL_CONFIG: {error}') from None


def model_allowed(model):
    """Hosted runs use the pinned GPT-5.4 mini models; a local server runs only its configured model."""
    server = local_server()
    return model == server['model'] if server else model in ALLOWED_MODELS


# Reasoning tokens count against this budget. Contracts with several milestones used up to ~8.9k
# tokens in one call, so 8192 cut realistic agreements off before any source was returned; a v2
# review-period contract then used 14.9k reasoning tokens and was cut off at 16384.
MAX_OUTPUT_TOKENS = 32768
# A model server of our own (vLLM on Modal, mlx_lm) has no reasoning tokens, and refuses a request
# whose prompt plus reply limit exceeds its context length (16384 on Modal): a contract is 1-3k tokens.
LOCAL_MAX_OUTPUT_TOKENS = 8192
# Statuses that mean the request was not served; seconds to wait before each new request.
RETRY_STATUS = {429, 500, 502, 503, 504}
RETRY_DELAYS = (2, 6)
MAX_RETRY_AFTER = 20


def retry_delay(response, default):
    """Seconds to wait before resending, or None when resending cannot help (exhausted quota)."""
    if response.status_code == 429:
        try:
            if b'insufficient_quota' in response.read():
                return None
        except httpx.HTTPError:
            pass
    try:
        after = float(response.headers.get('retry-after', ''))
    except ValueError:
        return default
    return min(max(after, 0), MAX_RETRY_AFTER)


def context_length(client, server, headers):
    """The context length a vLLM server reports for its model (GET /models), or None when it does not say."""
    try:
        # A short wait: a server that does not answer this (or is still starting) gets the default limit.
        response = client.get(server['endpoint'] + '/models', headers=headers, timeout=httpx.Timeout(15, connect=5))
        if response.status_code == 200:
            for item in response.json().get('data') or []:
                if item.get('id') == server['model'] and isinstance(item.get('max_model_len'), int):
                    return item['max_model_len']
    except (httpx.HTTPError, ValueError, AttributeError):
        pass
    return None


def reply_limit(client, server, headers, system, user):
    """Reply tokens to ask our own server for: AGENT2_MAX_TOKENS or 8,192, and never more than the room the
    server's context leaves after the prompt (vLLM refuses prompt + max_tokens beyond it with HTTP 400)."""
    limit = int(os.getenv('AGENT2_MAX_TOKENS') or LOCAL_MAX_OUTPUT_TOKENS)
    window = context_length(client, server, headers)
    if window:
        prompt = (len(system) + len(user)) // 3 + 64  # about 4 characters a token; a third is on the safe side
        limit = min(limit, window - prompt)
        if limit < 1024:
            raise ModelError(f'MODEL_CONFIG: the model server\'s context ({window} tokens) leaves no room for a '
                             f'contract after a prompt of about {prompt} tokens; serve the model with a longer context.')
    return limit


def follow_pending(client, url, location, headers, deadline):
    """Modal answers 303 when a reply takes longer than 150 seconds (a model starting after a pause); its
    Location waits for the same call's result. Only the same host is followed, until the deadline."""
    base = httpx.URL(url)
    while True:
        target = base.join(location or '')
        if not location or target.host != base.host:
            raise ModelError('MODEL_HTTP_303: the model server redirected the request elsewhere.')
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise ModelError('MODEL_STARTING: the model server was still starting when the wait ran out; '
                             'try again in a minute.')
        response = client.get(target, headers=headers, timeout=httpx.Timeout(remaining, connect=15))
        if response.status_code != 303:
            return response
        location, base = response.headers.get('location'), target


def call_model(system, user, model):
    server = local_server()
    if not model_allowed(model):
        raise ModelError('MODEL_CONFIG: explicitly select the supported GPT-5.4 mini model, '
                         'or the AGENT2_MODEL served at AGENT2_BASE_URL.')
    if server:
        url = server['endpoint'] + '/chat/completions'
        key = server['key']
        body = chat_request(model, system, user, 'solidity_source', OUTPUT_SCHEMA, LOCAL_MAX_OUTPUT_TOKENS)
    else:
        url = 'https://api.openai.com/v1/responses'
        key = os.getenv('OPENAI_API_KEY', '').strip()
        if not key:
            raise ModelError('MODEL_CONFIG: OPENAI_API_KEY is missing from the local environment/.env.')
        body = {'model': model, 'instructions': system, 'input': user, 'store': False,
                'reasoning': {'effort': 'medium'}, 'max_output_tokens': MAX_OUTPUT_TOKENS,
                'text': {'format': {'type': 'json_schema', 'name': 'solidity_source',
                                    'strict': True, 'schema': OUTPUT_SCHEMA}}}
    headers = {'Authorization': 'Bearer ' + key} if key else {}
    start = time.monotonic()
    requests = 0
    try:
        # A 7B model on a laptop can need more than 5 minutes for one contract: AGENT2_TIMEOUT_SECONDS.
        wait = float(os.getenv('AGENT2_TIMEOUT_SECONDS') or 300)
        with httpx.Client(timeout=httpx.Timeout(wait, connect=15), follow_redirects=False,
                          trust_env=not (server and server['loopback'])) as client:
            if server:
                body['max_tokens'] = reply_limit(client, server, headers, system, user)
            for default_delay in (*RETRY_DELAYS, None):
                requests += 1
                try:
                    with client.stream('POST', url, headers=headers, json=body) as response:
                        if response.status_code == 303 and server:
                            response = follow_pending(client, url, response.headers.get('location'), headers,
                                                      start + wait)
                        if response.status_code != 200:
                            delay = (retry_delay(response, default_delay)
                                     if response.status_code in RETRY_STATUS and default_delay is not None else None)
                            if delay is None and server:
                                # Our own model server: its reason (for example a length limit) says what to fix.
                                reason = ' '.join(response.read()[:300].decode('utf-8', 'replace').split())
                                raise ModelError(f'MODEL_HTTP_{response.status_code}: the model server at '
                                                 f'{server["host"]} refused the request: {reason}')
                            if delay is None:
                                raise ModelError(f'MODEL_HTTP_{response.status_code}: check API credentials, quota, '
                                                 f'and model access ({requests} request{"s" if requests > 1 else ""}).')
                            time.sleep(delay)
                            continue
                        chunks = bytearray()
                        for chunk in response.iter_bytes():
                            chunks.extend(chunk)
                            if len(chunks) > 1024 * 1024:
                                raise ModelError('MODEL_SIZE: response exceeds 1 MiB.')
                except (httpx.ConnectError, httpx.ConnectTimeout):
                    # Nothing reached the provider, so nothing was generated or billed.
                    if default_delay is None:
                        raise
                    time.sleep(default_delay)
                    continue
                data = json.loads(chunks)
                if server:
                    data = as_responses(data)
                break
    except httpx.HTTPError:
        raise ModelError(f'MODEL_NETWORK: request failed or timed out ({requests} request'
                         f'{"s" if requests > 1 else ""}).') from None
    except (ValueError, TypeError):
        raise ModelError('MODEL_FORMAT: provider returned invalid JSON.') from None
    # Explicit allowlist: never persist HTTP headers or credentials.
    metadata = {'provider': f"openai-compatible:{server['host']}" if server else 'openai',
                'requestedModel': model, 'returnedModel': data.get('model'),
                'responseId': data.get('id'), 'usage': data.get('usage'),
                'elapsedSeconds': round(time.monotonic() - start, 3),
                'reasoningEffort': None if server else 'medium', 'maxOutputTokens': body.get('max_tokens', MAX_OUTPUT_TOKENS),
                'apiCalls': requests}
    try:
        source = read_output(data)
    except ModelError as error:
        return {'source': None, 'metadata': metadata, 'error': str(error)}
    return {'source': source, 'metadata': metadata, 'error': None}
