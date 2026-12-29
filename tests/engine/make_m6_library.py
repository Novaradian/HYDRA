# Made tests/engine/m6_library_core.ts from tests/node/library.ts while the classic solver existed (the same library test with
# every simulation on hydra-core). Since 0.8 hydra-core is the only engine: tests/node/library.ts itself runs on hydra-core and
# m6_library_core.ts re-exports it, so there is nothing to generate any more.
print('nothing to generate: tests/node/library.ts runs on hydra-core (0.8)')
