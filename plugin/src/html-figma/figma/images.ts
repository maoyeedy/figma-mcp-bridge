import { getImageFills } from "../utils";

type ImagePaintWithBytes = Omit<ImagePaint, "imageHash"> & {
  imageHash?: string | null;
  intArr?: Uint8Array;
};

export async function processImages(layer: RectangleNode | TextNode) {
  const images = getImageFills(layer);
  return (
    images &&
    Promise.all(
      images.map(async (image: ImagePaintWithBytes) => {
        if (image && image.intArr) {
          image.imageHash = await figma.createImage(image.intArr).hash;
          delete image.intArr;
        }
      })
    )
  );
}
