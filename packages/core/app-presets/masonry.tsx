import { Image } from "@promi/ui";

export default function Masonry({ args: { images, columns = 3 } }) {
  return <div style={{ columns: `140px ${Math.min(columns, images.length)}`, columnGap: 8 }}>
    {images.map((path, index) => <Image key={index} path={path} alt={path.split("/").pop()}
      style={{ display: "block", width: "100%", marginBottom: 8, borderRadius: 8, breakInside: "avoid" }} />)}
  </div>;
}
