# CI workflows — move into .github/workflows/

The desktop bridge cannot write under `.github/`. When you create the GitHub repo, move these two files:

```
mkdir -p .github/workflows
move deploy\ci-workflows\ci.yml .github\workflows\ci.yml
move deploy\ci-workflows\release.yml .github\workflows\release.yml
```

They are identical to the copies validated in session 01.
