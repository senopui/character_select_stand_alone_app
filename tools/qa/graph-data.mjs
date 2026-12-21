export const ipa = {
    image: 'fixture', preModel: 'ip-adapter->clip.safetensors', preRes: 512,
    postModel: 'IPA->adapter.safetensors', postStr: 1, postStart: 0, postEnd: 1,
};
export const control = { ...ipa, preModel: 'CannyEdgePreprocessor', postModel: 'cn.safetensors' };
export const slot = ['blue_sky.safetensors', 0.7, 0.5, 'ALL'];
export const detailer = {
    mask_filter_method: 'sam_vit_b.pth', model: 'bbox/face.pt', prompt: 'a face', negative_prompt: 'blur',
    denoise: 0.35, mask_blur: 4, confidence: 0.5, dilate_erode: 4, mask_merge_invert: 'center-1',
};

export function fixture(unet, regional) {
    return {
        model: 'base.safetensors', step: 24, cfg: unet ? 4.5 : 6, width: 1024, height: 1024,
        seed: 314159, vpred: 0, sampler: 'euler_ancestral', scheduler: 'normal',
        ...(regional ? { positive_left: 'left', positive_right: 'right' } : { positive: 'lantern' }),
        negative: 'bad quality', img_prefix: 'probe',
        hifix: { enable: false, colorTransfer: 'None', model: '4x.pth', steps: 20, scale: 1.5, denoise: 0.4, seed: 314159 },
        refiner: { enable: false, model: 'refiner.safetensors', ratio: 0.8 },
        regional: { ratio: '1,1', str_left: 1, str_right: 1, option_left: 'default', option_right: 'default' },
        vae: { vae_override: false, vae: 'None' }, controlnet: [], adetailer: [], lora: [], forge_dtype: {},
        ...(unet ? { unet: { enable: true, model: 'base.safetensors', dtype: 'default', clip_type: 'stable_diffusion',
            clip_model: 'qwen_3_06b_base.safetensors', clip_device: 'default', vae_model: 'qwen_image_vae.safetensors' } } : {}),
    };
}
