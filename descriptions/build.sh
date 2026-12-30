set -euo pipefail
src=$(mktemp -d)
curl --fail --silent --show-error --location https://github.com/zlib-ng/zlib-ng/archive/425439062b114a0f6cf625022c41d929c7e879f9.tar.gz | tar xz --strip-components=1 -C "$src"
cmake -S "$src" -B "$src/build" -DZLIB_ENABLE_TESTS=OFF -DWITH_GTEST=OFF -DCMAKE_BUILD_TYPE=Release
cmake --build "$src/build" --target zlib --parallel 2
cp "$src/build/libz-ng.so" tools/dump-audit-cue/
docker build -t pak-inspector tools/dump-audit-cue
