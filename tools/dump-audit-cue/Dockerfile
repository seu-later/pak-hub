FROM mcr.microsoft.com/dotnet/sdk:9.0 AS build
WORKDIR /src
COPY CueProbe.csproj .
RUN dotnet restore
COPY *.cs .
RUN dotnet publish --no-restore -c Release -o /out

FROM mcr.microsoft.com/dotnet/runtime:9.0
WORKDIR /app
COPY --from=build /out .
COPY libz-ng.so .
USER app
ENTRYPOINT ["dotnet", "CueProbe.dll", "--facts"]
