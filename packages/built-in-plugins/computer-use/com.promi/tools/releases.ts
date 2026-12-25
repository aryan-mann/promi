// Reviewed upstream CLI archives and executable SHA-256 values; never follow a mutable latest tag.
export const version = "0.84.0";
export const releases = {
  "darwin-arm64": {
    "file": "cua-driver-rs-0.84.0-darwin-arm64-cli.tar.gz",
    "entry": "cua-driver-rs-0.84.0-darwin-arm64-cli/CuaDriver.app/Contents/MacOS/cua-driver",
    "binary": "bc74c771f5c0719e8def6891844bc5c2e12b6d6333287f2cbb746c91a9dd1ea7",
    "archive": "18a31f9f4e600f8cd7fe3625bd1da6a590f03bcd4731527b2a4cf07dcbe15065",
    "bytes": 13592067
  },
  "darwin-x86_64": {
    "file": "cua-driver-rs-0.84.0-darwin-x86_64-cli.tar.gz",
    "entry": "cua-driver-rs-0.84.0-darwin-x86_64-cli/CuaDriver.app/Contents/MacOS/cua-driver",
    "binary": "1eee3895b136bf0a0882272bd58214740bbf15757ebdb8e4fe30b0399c2609b3",
    "archive": "9d1eb5552efaa69903c61dfc3f83cd7f7e9fe6162ac155ff8e235df8d6a0fdc9",
    "bytes": 15099833
  },
  "linux-arm64": {
    "file": "cua-driver-rs-0.84.0-linux-arm64-cli.tar.gz",
    "entry": "cua-driver",
    "binary": "510f0de377f5507425c11fd9b1a4fd7a2acd609cb7d4def0350b89dea69f97b3",
    "archive": "be65279d5c211c4f1a13b7f601997aae333312a22f03995aa1efad7985da8c96",
    "bytes": 16638072
  },
  "linux-x86_64": {
    "file": "cua-driver-rs-0.84.0-linux-x86_64-cli.tar.gz",
    "entry": "cua-driver",
    "binary": "2152d54fe9c9a470513c7bcf0927ad9bd749ccca1748dec15511e53e8ff0860a",
    "archive": "2d7f02c4b83ae2a08a5bcb3e0b899e665869585f68f14be174c7e24c72e16684",
    "bytes": 17695395
  },
  "windows-arm64": {
    "file": "cua-driver-rs-0.84.0-windows-arm64-cli.zip",
    "entry": "cua-driver-rs-0.84.0-windows-arm64-cli/cua-driver.exe",
    "binary": "0c50f0e9cb7fb60294353a3f8ce703afc894bbb0735aeda26cd5409aa4ca4268",
    "archive": "48679952676ff436bdfc98c3dc65a4fe285149ce0af1e10ddbb5086d7c31e8b1",
    "bytes": 21467209
  },
  "windows-x86_64": {
    "file": "cua-driver-rs-0.84.0-windows-x86_64-cli.zip",
    "entry": "cua-driver-rs-0.84.0-windows-x86_64-cli/cua-driver.exe",
    "binary": "f02a231cff8fbf4a5fdb95b9eded8c281858e80820871c179d77d1e54c6396d8",
    "archive": "6f02c9c9968b1219f09c2c89912accabfd81e938dc5b676bf3566eb298c50cb8",
    "bytes": 22999962
  }
} as const;
