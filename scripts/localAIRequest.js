// Shared by SAA's desktop transport and the local ik_llama verification tool.
export function localAIRequest({ temperature, n_predict, systemPrompt, userPrompt }) {
    return {
        temperature, n_predict,
        cache_prompt: true,
        stop: ['<|im_end|>'],
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: String(userPrompt || '') },
        ],
    };
}
