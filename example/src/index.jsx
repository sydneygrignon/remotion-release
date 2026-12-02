import React from "react";
import {
  AbsoluteFill,
  Composition,
  Img,
  interpolate,
  registerRoot,
  staticFile,
  useCurrentFrame,
} from "remotion";

function TitleCard() {
  const frame = useCurrentFrame();
  const x = interpolate(frame, [0, 11], [24, 96]);
  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#172537",
        color: "#f5f0df",
        display: "grid",
        placeContent: "center",
        fontFamily: "system-ui",
        fontSize: 34,
      }}
    >
      <Img
        src={staticFile("mark.svg")}
        style={{ position: "absolute", left: x, top: 28, width: 42 }}
      />
      Release demo
    </AbsoluteFill>
  );
}

function Root() {
  return (
    <Composition
      id="MyVideo"
      component={TitleCard}
      durationInFrames={12}
      fps={24}
      width={320}
      height={180}
    />
  );
}

registerRoot(Root);
