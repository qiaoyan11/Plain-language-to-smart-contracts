/** What a stopped run means for the person, and what to do next, from the failure code. */
export function failureHelp(code?: string) {
  if (!code)
    return "A step stopped before it finished, so no contract was checked. Start another generation to try again; your confirmed rules stay the same.";
  if (
    /^(MODEL_NETWORK|MODEL_STARTING|MODEL_HTTP_30\d|MODEL_HTTP_50[234]|PYTHON_TIMEOUT)/.test(code)
  )
    return "The AI model did not answer in time. After a pause it can take a few minutes to start. Wait a minute, then start another generation; your confirmed rules stay the same.";
  if (/^MODEL_HTTP_(429|5\d\d)/.test(code))
    return "The AI model service is busy or unavailable right now. Wait a minute, then start another generation.";
  if (/^MODEL_HTTP_4\d\d/.test(code))
    return "The AI model refused the request, so trying again will not help. Whoever runs this app needs to change its model settings; the technical details below say why.";
  if (code === "MODEL_CONFIG")
    return "The AI model for writing contracts is not set up correctly on this server. Whoever runs this app needs to fix its settings; the technical details below say how.";
  if (/^(VALIDATOR|COMPILER|SOLC|TOOL)/.test(code))
    return "The contract checker could not run, so the contract was not checked and cannot be deployed. Start another generation to try again.";
  return "A step stopped before it finished, so no contract was checked. Start another generation to try again; your confirmed rules stay the same.";
}
