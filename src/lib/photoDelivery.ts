export type PhotoVariant = 'avatar' | 'card' | 'detail' | 'gallery';

const WIDTH: Record<PhotoVariant, number> = {
  avatar: 192, card: 640, detail: 960, gallery: 1280,
};

export function deliveryPhoto(uri: string, variant: PhotoVariant): string {
  // Only public, versioned delivery URLs from our Cloudinary environment.
  // Signed, pre-transformed, legacy unversioned and local picker URLs are kept.
  const match = uri.match(/^(https:\/\/res\.cloudinary\.com\/dxee0x4hf\/image\/upload\/)(v\d+\/[A-Za-z0-9_/-]+\.(?:jpe?g|png|webp))$/i);
  return match ? `${match[1]}c_limit,w_${WIDTH[variant]}/f_auto/q_auto/${match[2]}` : uri;
}
