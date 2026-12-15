FROM nineseconds/mtg:2 AS mtg
FROM alpine:3.20
COPY --from=mtg /mtg /usr/local/bin/mtg
CMD ["sh", "-c", "mtg simple-run 0.0.0.0:3128 $SECRET"]
